import "./review-workspace.css";
import { isWebsiteSession } from "./account-session";
import { useEffect, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { AuthGate } from "./auth";
import type { ReadingAnchor } from "../shared/anchors.js";
import { ReviewerGate } from "./ReviewerGate";
import {
  useAutomaticReview,
  labels as modelLabels,
  reasons as modelReasons,
  categoryLabels,
  type Job,
} from "./AutomaticReview";
import { OperationsPanel } from "./OperationsPanel";
import { validPublicSnapshotV1 } from "../supabase/functions/_shared/snapshot";

type ReviewItem = {
  id: string;
  kind: "novel" | "book-analysis";
  status: string;
  sha256: string;
  created_at: string;
  public_pen_name: string;
};
type ReportItem = {
  id: string;
  publication_id: string;
  reason_code: string;
  details: string;
  status: string;
  created_at: string;
};
type CommentItem = {
  id: string;
  publication_id: string;
  author_uid: string;
  display_name: string;
  body: string;
  status: string;
  created_at: string;
  anchor?: ReadingAnchor | null;
  parent_id?: string | null;
};
type CommentReportItem = {
  id: string;
  comment_id: string;
  reason_code: string;
  details: string;
  status: string;
  created_at: string;
};
type AppealItem = {
  id: string;
  submission_id: string;
  owner_uid: string;
  revision_sha256: string;
  community_submissions: { kind: "novel" | "book-analysis" };
  from_status: string;
  reason: string;
  status: string;
  created_at: string;
};
type QueueType =
  "work" | "comment" | "report" | "commentReport" | "appeal" | "model";
type QueueRow = {
  key: string;
  type: QueueType;
  title: string;
  summary: string;
  at: string;
  work?: ReviewItem;
  comment?: CommentItem;
  report?: ReportItem;
  commentReport?: CommentReportItem;
  appeal?: AppealItem;
  job?: Job;
};
const submissionLabels: Record<string, string> = {
  submitted: "等待人工审核",
  human_review: "人工审核中",
  approved: "已批准，等待发布",
  published: "已公开",
  needs_changes: "等待作者修改",
  rejected: "已拒绝",
  withdrawn: "已撤回",
};
const typeLabels: Record<QueueType, string> = {
  work: "待审投稿",
  comment: "评论待审",
  report: "举报待办",
  commentReport: "评论举报",
  appeal: "作者申诉",
  model: "模型疑难",
};
const reasonLabels: Record<string, string> = {
  child_safety: "未成年人安全",
  threats: "现实威胁",
  sexual_violence: "性暴力",
  harassment: "骚扰",
  copyright: "版权疑点",
  privacy: "隐私",
  spam: "垃圾内容",
  other: "其他问题",
};
const dateLabel = (value: string) =>
  value
    ? new Date(value).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "未提供时间";
type Snapshot = Record<string, unknown>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function privateJson(
  path: string,
  token: string,
  options: RequestInit = {},
) {
  const response = await fetch(path, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(options.headers ?? {}),
    },
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`服务暂时不可用（${response.status}）`);
  return response.json() as Promise<unknown>;
}

export function ReviewWorkspace({
  session,
}: {
  session: Pick<Session, "access_token">;
}) {
  const [queue, setQueue] = useState<ReviewItem[]>([]);
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [locatedComment, setLocatedComment] = useState<CommentItem | null>(
    null,
  );
  const [commentFocusId, setCommentFocusId] = useState<string | null>(null);
  const [commentReports, setCommentReports] = useState<CommentReportItem[]>([]);
  const [appeals, setAppeals] = useState<AppealItem[]>([]);
  const [selected, setSelected] = useState<ReviewItem | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [reasonCode, setReasonCode] = useState("content_reviewed");
  const [privateNote, setPrivateNote] = useState("");
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [reportDecision, setReportDecision] = useState("");
  const [commentDecision, setCommentDecision] = useState("");
  const [commentReportDecision, setCommentReportDecision] = useState("");
  const [appealDecision, setAppealDecision] = useState("");

  const [focused, setFocused] = useState<string | null>(null);
  const [filter, setFilter] = useState<QueueType | "all" | "history">("all");
  const [search, setSearch] = useState("");
  const [order, setOrder] = useState("oldest");
  const [revision, setRevision] = useState(0);
  const [locatedWork, setLocatedWork] = useState<ReviewItem | null>(null);
  const requestVersion = useRef(0);
  const [operationsWarning, setOperationsWarning] = useState("");
  const refreshController = useRef<AbortController | null>(null);
  const auto = useAutomaticReview(session, revision);
  const refresh = async () => {
    refreshController.current?.abort();
    const controller = new AbortController();
    refreshController.current = controller;
    setLocatedComment(null);
    setCommentFocusId(null);
    setState("loading");
    try {
      const [
        workResponse,
        reportResponse,
        commentResponse,
        commentReportResponse,
        appealResponse,
      ] = (await Promise.all([
        privateJson("/api/community/v1/review", session.access_token, {
          signal: controller.signal,
        }),
        privateJson(
          "/api/community/v1/reports?scope=queue",
          session.access_token,
          { signal: controller.signal },
        ),
        privateJson(
          "/api/community/v1/comments?scope=queue",
          session.access_token,
          { signal: controller.signal },
        ),
        privateJson(
          "/api/community/v1/comment-reports?scope=queue",
          session.access_token,
          { signal: controller.signal },
        ),
        privateJson(
          "/api/community/v1/appeals?scope=queue",
          session.access_token,
          { signal: controller.signal },
        ),
      ])) as [
        { items?: ReviewItem[] },
        { items?: ReportItem[] },
        { items?: CommentItem[] },
        { items?: CommentReportItem[] },
        { items?: AppealItem[] },
      ];
      if (controller.signal.aborted) return;
      if (
        !Array.isArray(workResponse?.items) ||
        !Array.isArray(reportResponse?.items) ||
        !Array.isArray(commentResponse?.items) ||
        !Array.isArray(commentReportResponse?.items) ||
        !Array.isArray(appealResponse?.items)
      )
        throw new Error("队列格式无效");
      setQueue(workResponse.items.filter((item) => uuid.test(item.id)));
      setReports(reportResponse.items.filter((item) => uuid.test(item.id)));
      setComments(commentResponse.items.filter((item) => uuid.test(item.id)));
      setCommentReports(
        commentReportResponse.items.filter((item) => uuid.test(item.id)),
      );
      setAppeals(appealResponse.items.filter((item) => uuid.test(item.id)));
      setState("ready");
    } catch {
      if (!controller.signal.aborted) setState("error");
    }
  };
  useEffect(() => {
    void refresh();
    return () => {
      refreshController.current?.abort();
    };
  }, [session.access_token]);
  useEffect(
    () => () => {
      requestVersion.current++;
    },
    [],
  );
  useEffect(() => {
    if (!commentFocusId) return;
    const element = document.getElementById(`review-comment-${commentFocusId}`);
    if (element) {
      element.focus();
      setCommentFocusId(null);
    }
  }, [focused, locatedComment, commentFocusId]);
  const visibleComments =
    locatedComment && !comments.some((item) => item.id === locatedComment.id)
      ? [locatedComment, ...comments]
      : comments;

  const open = async (item: ReviewItem) => {
    const version = ++requestVersion.current;
    setSelected(item);
    setSnapshot(null);
    setMessage("");
    setChapterIndex(0);
    setBusy(true);
    try {
      const detail = (await privateJson(
        `/api/community/v1/review?id=${item.id}`,
        session.access_token,
      )) as {
        submission?: { sha256?: string };
        snapshotUrl?: string;
      };
      if (
        detail.submission?.sha256 !== item.sha256 ||
        typeof detail.snapshotUrl !== "string"
      )
        throw new Error("修订已变化");
      const signed = new URL(detail.snapshotUrl);
      const storageOrigin = new URL(import.meta.env.VITE_COMMUNITY_SUPABASE_URL)
        .origin;
      if (
        signed.origin !== storageOrigin ||
        !signed.pathname.startsWith("/storage/v1/object/sign/community-intake/")
      ) {
        throw new Error("审核文件地址无效");
      }
      const file = await fetch(signed, { cache: "no-store" });
      if (!file.ok) throw new Error("审核文件暂时无法下载");
      const bytes = await file.arrayBuffer();
      if (bytes.byteLength > 32 * 1024 * 1024)
        throw new Error("审核文件超出预算");
      const actual = Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("");
      if (actual !== item.sha256) throw new Error("审核文件校验失败");
      const parsed: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
      if (
        !validPublicSnapshotV1(parsed) ||
        (parsed as Snapshot).kind !== item.kind
      )
        throw new Error("审核文件格式无效");
      if (version === requestVersion.current) setSnapshot(parsed as Snapshot);
    } catch (error) {
      if (version === requestVersion.current)
        setMessage(error instanceof Error ? error.message : "无法打开审核文件");
    } finally {
      if (version === requestVersion.current) setBusy(false);
    }
  };

  const decide = async (decision: string) => {
    if (!selected || !snapshot || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const result = (await privateJson(
        `/api/community/v1/review?id=${selected.id}`,
        session.access_token,
        {
          method: "POST",
          body: JSON.stringify({
            decision,
            revisionSha256: selected.sha256,
            reasonCode,
            privateNote,
          }),
        },
      )) as { status?: string };
      setMessage(`审核状态已更新：${result.status ?? "已处理"}`);
      setFocused(null);
      setSelected(null);
      setSnapshot(null);
      setPrivateNote("");
      setLocatedWork(null);
      setRevision((v) => v + 1);
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "审核失败");
    } finally {
      setBusy(false);
    }
  };

  const decideReport = async (reportId: string, decision: string) => {
    if (busy) return;
    setBusy(true);
    setReportDecision("");
    try {
      const result = (await privateJson(
        "/api/community/v1/report-decision",
        session.access_token,
        {
          method: "POST",
          body: JSON.stringify({
            reportId,
            decision,
            reasonCode:
              decision === "take_down" ? "confirmed_harm" : "report_reviewed",
            privateNote,
          }),
        },
      )) as { status?: string };
      setReportDecision(`举报已处理：${result.status ?? "已处理"}`);
      setFocused(null);
      setSelected(null);
      setSnapshot(null);
      setPrivateNote("");
      setLocatedWork(null);
      setRevision((v) => v + 1);
      await refresh();
    } catch (error) {
      setReportDecision(
        error instanceof Error ? error.message : "举报处理失败",
      );
    } finally {
      setBusy(false);
    }
  };

  const decideComment = async (commentId: string, decision: string) => {
    if (busy) return;
    setBusy(true);
    setCommentDecision("");
    try {
      const result = (await privateJson(
        "/api/community/v1/comment-decision",
        session.access_token,
        {
          method: "POST",
          body: JSON.stringify({
            commentId,
            decision,
            reasonCode:
              decision === "approve" ? "reviewed_content" : "policy_violation",
            privateNote,
          }),
        },
      )) as { status?: string };
      setCommentDecision(`评论已处理：${result.status ?? "已处理"}`);
      setFocused(null);
      setSelected(null);
      setSnapshot(null);
      setPrivateNote("");
      setLocatedWork(null);
      setRevision((v) => v + 1);
      await refresh();
    } catch (error) {
      setCommentDecision(
        error instanceof Error ? error.message : "评论处理失败",
      );
    } finally {
      setBusy(false);
    }
  };

  const decideCommentReport = async (reportId: string, decision: string) => {
    if (busy) return;
    setBusy(true);
    setCommentReportDecision("");
    try {
      const result = (await privateJson(
        "/api/community/v1/comment-report-decision",
        session.access_token,
        {
          method: "POST",
          body: JSON.stringify({
            reportId,
            decision,
            reasonCode:
              decision === "take_down" ? "confirmed_harm" : "report_reviewed",
            privateNote,
          }),
        },
      )) as { status?: string };
      setCommentReportDecision(`评论举报已处理：${result.status ?? "已处理"}`);
      setFocused(null);
      setSelected(null);
      setSnapshot(null);
      setPrivateNote("");
      setLocatedWork(null);
      setRevision((v) => v + 1);
      await refresh();
    } catch (error) {
      setCommentReportDecision(
        error instanceof Error ? error.message : "评论举报处理失败",
      );
    } finally {
      setBusy(false);
    }
  };

  const decideAppeal = async (appealId: string, decision: string) => {
    if (busy || !privateNote.trim()) {
      setAppealDecision("处理申诉需要填写具体审核意见。");
      return;
    }
    setBusy(true);
    setAppealDecision("");
    try {
      const result = (await privateJson(
        "/api/community/v1/appeal-decision",
        session.access_token,
        {
          method: "POST",
          body: JSON.stringify({
            appealId,
            decision,
            reviewerNote: privateNote.trim(),
          }),
        },
      )) as { status?: string };
      setAppealDecision(`申诉已处理：${result.status ?? "已处理"}`);
      setFocused(null);
      setSelected(null);
      setSnapshot(null);
      setPrivateNote("");
      setLocatedWork(null);
      setRevision((v) => v + 1);
      await refresh();
    } catch (error) {
      setAppealDecision(
        error instanceof Error ? error.message : "申诉处理失败",
      );
    } finally {
      setBusy(false);
    }
  };

  const visibleWorks =
    locatedWork && !queue.some((item) => item.id === locatedWork.id)
      ? [locatedWork, ...queue]
      : queue;
  const rows: QueueRow[] = [
    ...visibleWorks.map((work) => ({
      key: `work:${work.id}`,
      type: "work" as const,
      title: work.public_pen_name || "未署名作者",
      summary: `${work.kind === "novel" ? "原创小说" : "拆书分析"} · ${submissionLabels[work.status] || work.status}`,
      at: work.created_at,
      work,
    })),
    ...visibleComments.map((comment) => ({
      key: `comment:${comment.id}`,
      type: "comment" as const,
      title: comment.display_name,
      summary: comment.body,
      at: comment.created_at,
      comment,
    })),
    ...reports.map((report) => ({
      key: `report:${report.id}`,
      type: "report" as const,
      title: reasonLabels[report.reason_code] || report.reason_code,
      summary: report.details,
      at: report.created_at,
      report,
    })),
    ...commentReports.map((commentReport) => ({
      key: `commentReport:${commentReport.id}`,
      type: "commentReport" as const,
      title:
        reasonLabels[commentReport.reason_code] || commentReport.reason_code,
      summary: commentReport.details,
      at: commentReport.created_at,
      commentReport,
    })),
    ...appeals.map((appeal) => ({
      key: `appeal:${appeal.id}`,
      type: "appeal" as const,
      title: "作者申诉",
      summary: appeal.reason,
      at: appeal.created_at,
      appeal,
    })),
    ...(auto.data?.items || []).map((job) => ({
      key: `model:${job.id}`,
      type: "model" as const,
      title: `${job.submissionId ? "作品" : "评论"} · ${modelLabels[job.state] || job.state}`,
      summary: job.reasonCode
        ? modelReasons[job.reasonCode] || "请结合原稿复核"
        : `${job.completedUnits} / ${job.totalUnits || "待计算"} 段次`,
      at: "",
      job,
    })),
  ];
  const pendingRows = rows.filter(
    (row) => row.type !== "model" || row.job?.state === "needs_review",
  );
  const scoped =
    filter === "history"
      ? rows.filter(
          (row) => row.type === "model" && row.job?.state !== "needs_review",
        )
      : pendingRows.filter((row) => filter === "all" || row.type === filter);
  const matching = scoped
    .filter((row) =>
      `${row.title} ${row.summary} ${row.key}`
        .toLowerCase()
        .includes(search.toLowerCase()),
    )
    .sort((a, b) =>
      a.at && b.at
        ? (order === "oldest" ? 1 : -1) * (Date.parse(a.at) - Date.parse(b.at))
        : a.at
          ? -1
          : b.at
            ? 1
            : 0,
    );
  const task = rows.find((row) => row.key === focused);
  useEffect(() => {
    if (!focused) return;
    document
      .getElementById(`review-row-${focused}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [focused, matching.length]);
  const clearSelection = () => {
    requestVersion.current++;
    setFocused(null);
    setSelected(null);
    setSnapshot(null);
    setPrivateNote("");
    setMessage("");
    setReasonCode("content_reviewed");
    setReportDecision("");
    setCommentDecision("");
    setCommentReportDecision("");
    setAppealDecision("");
  };
  const choose = (row: QueueRow) => {
    if (busy) return;
    clearSelection();
    setFocused(row.key);
    if (row.work) void open(row.work);
  };
  const locateSubmission = async (id: string) => {
    if (busy) return;
    const known = visibleWorks.find((item) => item.id === id);
    if (known) {
      setFilter("all");
      setSearch("");
      choose({
        key: `work:${id}`,
        type: "work",
        title: "",
        summary: "",
        at: "",
        work: known,
      });
      return;
    }
    setBusy(true);
    try {
      const raw = (await privateJson(
        `/api/community/v1/review?id=${id}`,
        session.access_token,
      )) as {
        submission?: {
          id: string;
          kind: "novel" | "book-analysis";
          status: string;
          sha256: string;
          createdAt: string;
          publicPenName: string;
        };
      };
      const item = raw.submission;
      if (!item || !uuid.test(item.id)) throw new Error("missing");
      const work = {
        ...item,
        created_at: item.createdAt,
        public_pen_name: item.publicPenName,
      };
      clearSelection();
      setLocatedWork(work);
      setFocused(`work:${id}`);
      setFilter("all");
      setSearch("");
      await open(work);
    } catch {
      setMessage("无法打开该稿件，请刷新待办后重试。");
    } finally {
      setBusy(false);
    }
  };
  const locateComment = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      let item = visibleComments.find((item) => item.id === id);
      if (!item) {
        const raw = (await privateJson(
          `/api/community/v1/comments?scope=queue&id=${id}`,
          session.access_token,
        )) as { items?: CommentItem[] };
        item = raw.items?.find((item) => item.id === id);
      }
      if (!item) throw new Error("missing");
      clearSelection();
      setLocatedComment(item);
      setFocused(`comment:${id}`);
      setFilter("all");
      setSearch("");
      setCommentFocusId(id);
    } catch {
      setMessage("这条评论可能已处理，或暂时无法读取，请刷新核对。");
    } finally {
      setBusy(false);
    }
  };
  const chapters =
    snapshot?.kind === "novel"
      ? (snapshot.chapters as Array<{ title: string; content: string }>)
      : [];
  const dimensions =
    snapshot?.kind === "book-analysis"
      ? (snapshot.dimensions as Array<{
          key: string;
          selected: boolean;
          entries: Array<{ label: string; text: string }>;
        }>)
      : [];
  return (
    <main
      id="main-content"
      className={`review-shell review-workspace ${task ? "has-selection" : ""}`}
    >
      <a className="back-link" href="/community-works/">
        ← 返回作品集
      </a>
      <header className="review-heading">
        <div>
          <h1>作品审核</h1>
          <span>
            队列待办 <b>{state === "ready" ? pendingRows.length : "—"}</b> 项 ·
            优先处理最早待办
          </span>
        </div>
        <button
          type="button"
          disabled={busy || state === "loading"}
          onClick={() => {
            setRevision((v) => v + 1);
            void refresh();
          }}
        >
          刷新待办
        </button>
      </header>
      <div className="review-service-bar">
        <span className={`service-indicator ${auto.error ? "is-error" : ""}`}>
          {auto.error
            ? "模型状态未知"
            : !auto.data
              ? "模型状态读取中"
              : auto.data.enabled
                ? "Agnes 自动审核中"
                : "自动审核已暂停"}
        </span>
        {auto.data && (
          <span>
            今日模型调用 {auto.data.callsToday} / {auto.data.dailyLimit}{" "}
            <small>UTC</small>
          </span>
        )}
        <details className="review-health">
          <summary>运行状态与容量</summary>
          <div className="review-health-popover">
            <OperationsPanel
              session={session}
              revision={revision}
              onWarning={setOperationsWarning}
            />
            <section aria-label="模型审核与疑难待办">
              <h2>模型审核与疑难待办</h2>
              <p>
                Agnes
                对每段内容检查两次；疑点、结果不一致或调用失败会进入模型疑难。模型信号不代表违规结论，需结合原稿复核。
              </p>
              {auto.data && (
                <p>
                  {auto.data.autoPublish
                    ? "自动公开开关开启；发布仍需服务端允许。"
                    : "自动公开未开启。"}{" "}
                  需要复核 {auto.data.pending}{" "}
                  项；这里只显示最近返回的模型记录。
                </p>
              )}
            </section>
          </div>
        </details>
      </div>
      {operationsWarning && (
        <p role="alert" className="review-notice">
          {operationsWarning} · 展开“运行状态与容量”查看详情。
        </p>
      )}
      {auto.error && (
        <p role="alert" className="review-notice">
          模型审核状态暂时无法读取，疑难任务数量未知。请刷新重试。
        </p>
      )}
      {state === "error" && (
        <p role="alert" className="review-notice">
          审核服务不可用或账号没有审核权限。请刷新重试，当前不能执行审核。
        </p>
      )}
      {[
        message,
        reportDecision,
        commentDecision,
        commentReportDecision,
        appealDecision,
      ]
        .filter(Boolean)
        .map((text, i) => (
          <p key={i} role="status" className="review-notice">
            {text}
          </p>
        ))}
      <nav className="review-categories" aria-label="审核任务分类">
        {(
          [
            "all",
            "work",
            "comment",
            "report",
            "commentReport",
            "appeal",
            "model",
            "history",
          ] as const
        ).map((type) => (
          <button
            key={type}
            type="button"
            disabled={busy}
            aria-pressed={filter === type}
            onClick={() => {
              clearSelection();
              setFilter(type);
              setSearch("");
            }}
          >
            {type === "all"
              ? "全部待办"
              : type === "history"
                ? "审核记录"
                : typeLabels[type]}
            <span>
              {(type === "model" || type === "history") && !auto.data
                ? "—"
                : state !== "ready" && type !== "model" && type !== "history"
                  ? "—"
                  : type === "all"
                    ? pendingRows.length
                    : type === "history"
                      ? rows.filter(
                          (row) =>
                            row.type === "model" &&
                            row.job?.state !== "needs_review",
                        ).length
                      : pendingRows.filter((row) => row.type === type).length}
            </span>
          </button>
        ))}
      </nav>
      <div className="review-split">
        <section className="review-inbox" aria-label="审核任务列表">
          <div className="review-list-tools">
            <label className="review-search">
              <span className="sr-only">搜索当前队列</span>
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索作者、内容或编号"
                disabled={busy}
              />
            </label>
            <label>
              <span className="sr-only">任务排序</span>
              <select value={order} onChange={(e) => setOrder(e.target.value)}>
                <option value="oldest">最早优先</option>
                <option value="newest">最新优先</option>
              </select>
            </label>
          </div>
          <div className="review-task-rows">
            {state === "loading" &&
            filter !== "model" &&
            filter !== "history" ? (
              <p className="review-empty" role="status">
                正在读取待办…
              </p>
            ) : state === "error" &&
              filter !== "model" &&
              filter !== "history" ? (
              <p className="review-empty">队列读取失败，请重试</p>
            ) : matching.length ? (
              matching.map((row) => (
                <button
                  type="button"
                  className="review-task-row"
                  key={row.key}
                  id={`review-row-${row.key}`}
                  disabled={busy}
                  aria-pressed={focused === row.key}
                  onClick={() => choose(row)}
                >
                  <span className={`task-type type-${row.type}`}>
                    {row.type === "model" && filter === "history"
                      ? "模型记录"
                      : typeLabels[row.type]}
                  </span>
                  <strong>{row.title}</strong>
                  <p>{row.summary || "暂无补充说明"}</p>
                  <small>{row.at ? dateLabel(row.at) : "模型审核任务"}</small>
                </button>
              ))
            ) : (
              <div className="review-empty">
                <strong>
                  {search ? "没有匹配的任务" : "当前分类没有待办"}
                </strong>
                <p>
                  {search
                    ? "调整关键词，或切换分类。"
                    : "可切换其他分类，或查看审核记录。"}
                </p>
              </div>
            )}
          </div>
          <footer className="review-list-footer">
            当前已加载 {scoped.length} 项 · 匹配 {matching.length} 项<br />
            仅搜索已返回记录，时间为北京时间；模型疑难可能与人工队列指向同一内容。
          </footer>
        </section>
        <section className="review-detail-pane" aria-label="审核任务详情">
          {!task ? (
            <div className="review-detail-empty">
              <span aria-hidden="true">✓</span>
              <h2>
                {state === "ready" && !pendingRows.length && !!auto.data
                  ? "当前没有待处理任务"
                  : "选择一条任务开始处理"}
              </h2>
              <p>
                左侧选择投稿、评论、举报或申诉。内容、审核依据和处理操作会集中显示在这里。
              </p>
              {matching[0] && (
                <button
                  type="button"
                  disabled={busy || state !== "ready"}
                  onClick={() => choose(matching[0]!)}
                >
                  处理第一条待办
                </button>
              )}
            </div>
          ) : (
            <>
              <header className="review-detail-heading">
                <div>
                  <span className="task-type">{typeLabels[task.type]}</span>
                  <h2>{task.title}</h2>
                  <small>{task.at ? dateLabel(task.at) : "模型审核记录"}</small>
                </div>
                <button
                  className="review-back"
                  type="button"
                  disabled={busy}
                  onClick={clearSelection}
                >
                  返回列表
                </button>
              </header>
              <div
                className="review-detail-content"
                id={
                  task.comment ? `review-comment-${task.comment.id}` : undefined
                }
                tabIndex={-1}
              >
                {task.comment && (
                  <>
                    <h3>评论内容</h3>
                    {task.comment.anchor && (
                      <blockquote className="review-quote">
                        <small>
                          第 {task.comment.anchor.section + 1} 章 / 维度 · 条目{" "}
                          {task.comment.anchor.entry + 1}
                        </small>
                        <p>{task.comment.anchor.quote || "整章 / 整条分析"}</p>
                      </blockquote>
                    )}
                    <p className="review-manuscript">{task.comment.body}</p>
                    <details className="review-technical">
                      <summary>关联记录与版本</summary>
                      <p>
                        作品 <code>{task.comment.publication_id}</code>
                      </p>
                      <p>
                        评论 <code>{task.comment.id}</code>
                      </p>
                      {task.comment.parent_id && (
                        <p>
                          回复评论 <code>{task.comment.parent_id}</code>
                        </p>
                      )}
                      {task.comment.anchor && (
                        <p>
                          绑定公开版本{" "}
                          <code>{task.comment.anchor.revisionId}</code>
                        </p>
                      )}
                    </details>
                  </>
                )}
                {task.report && (
                  <>
                    <h3>作品举报说明</h3>
                    <p className="review-manuscript">
                      {task.report.details || "未填写补充说明"}
                    </p>
                    <p className="review-context-note">
                      举报类别仅是提交者的描述，核实后再决定是否下架。
                    </p>
                    <details className="review-technical">
                      <summary>关联记录</summary>
                      <p>
                        作品 <code>{task.report.publication_id}</code>
                      </p>
                      <p>
                        举报 <code>{task.report.id}</code>
                      </p>
                    </details>
                  </>
                )}
                {task.commentReport && (
                  <>
                    <h3>评论举报说明</h3>
                    <p className="review-manuscript">
                      {task.commentReport.details || "未填写补充说明"}
                    </p>
                    <details className="review-technical">
                      <summary>关联记录</summary>
                      <p>
                        评论 <code>{task.commentReport.comment_id}</code>
                      </p>
                      <p>
                        举报 <code>{task.commentReport.id}</code>
                      </p>
                    </details>
                  </>
                )}
                {task.appeal && (
                  <>
                    <h3>申诉理由</h3>
                    <p className="review-manuscript">{task.appeal.reason}</p>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void open({
                          id: task.appeal!.submission_id,
                          kind: task.appeal!.community_submissions.kind,
                          sha256: task.appeal!.revision_sha256,
                          status: task.appeal!.from_status,
                          created_at: task.appeal!.created_at,
                          public_pen_name: "",
                        })
                      }
                    >
                      查看原稿
                    </button>
                  </>
                )}
                {task.job && (
                  <>
                    <h3>{modelLabels[task.job.state] || task.job.state}</h3>
                    <p>
                      已完成 {task.job.completedUnits} /{" "}
                      {task.job.totalUnits || "待计算"} 段次
                    </p>
                    {task.job.reasonCode && (
                      <p className="review-manuscript">
                        {modelReasons[task.job.reasonCode] || "需要人工复核。"}
                      </p>
                    )}
                    {!!task.job.categories.length && (
                      <p>
                        复核方向：
                        {task.job.categories
                          .map((c) => categoryLabels[c] || "其他疑点")
                          .join("、")}
                        。这些是模型信号，不是违规结论。
                      </p>
                    )}
                    <div className="review-actions">
                      {task.job.submissionId && (
                        <button
                          disabled={busy}
                          onClick={() =>
                            void locateSubmission(task.job!.submissionId!)
                          }
                        >
                          查看{task.job.state === "published" ? "已审" : "待审"}
                          作品
                        </button>
                      )}
                      {task.job.commentId && (
                        <button
                          disabled={busy}
                          onClick={() =>
                            void locateComment(task.job!.commentId!)
                          }
                        >
                          定位待审评论
                        </button>
                      )}
                    </div>
                  </>
                )}
                {selected && (task.work || task.appeal) && (
                  <section className="review-snapshot">
                    {busy && <p role="status">正在校验私有快照…</p>}
                    <details className="review-technical">
                      <summary>投稿状态与修订校验</summary>
                      <p>状态：{selected.status}</p>
                      <p>
                        投稿 <code>{selected.id}</code>
                      </p>
                      <p>
                        SHA-256 <code>{selected.sha256}</code>
                      </p>
                    </details>
                    {snapshot?.kind === "novel" && (
                      <>
                        <h3>{String(snapshot.title)}</h3>
                        <p>{String(snapshot.description)}</p>
                        <label>
                          查看章节
                          <select
                            value={chapterIndex}
                            onChange={(e) =>
                              setChapterIndex(Number(e.target.value))
                            }
                          >
                            {chapters.map((chapter, index) => (
                              <option key={index} value={index}>
                                {index + 1}. {chapter.title}
                              </option>
                            ))}
                          </select>
                        </label>
                        <article className="review-manuscript">
                          <h4>{chapters[chapterIndex]?.title}</h4>
                          <p>{chapters[chapterIndex]?.content}</p>
                        </article>
                      </>
                    )}
                    {snapshot?.kind === "book-analysis" && (
                      <>
                        <h3>
                          {String((snapshot.book as { title: string }).title)} ·
                          拆书分析
                        </h3>
                        {dimensions.map((dimension, index) => (
                          <details
                            key={dimension.key}
                            className="review-analysis"
                          >
                            <summary>
                              {index + 1}. {dimension.key} ·{" "}
                              {dimension.selected
                                ? `${dimension.entries.length} 条`
                                : "未选择"}
                            </summary>
                            {dimension.entries.map((entry, position) => (
                              <article
                                className="review-manuscript"
                                key={position}
                              >
                                <h4>{entry.label}</h4>
                                <p>{entry.text}</p>
                              </article>
                            ))}
                          </details>
                        ))}
                        <h4>作者点评</h4>
                        <p>{String(snapshot.authorCommentary)}</p>
                      </>
                    )}
                  </section>
                )}
              </div>
              {task.type !== "model" && (
                <div className="review-decision-bar">
                  <label className="review-task-note">
                    {task.appeal ? "审核意见（必填）" : "内部审核备注"}
                    <textarea
                      value={privateNote}
                      onChange={(e) => setPrivateNote(e.target.value)}
                      disabled={busy}
                      maxLength={task.work ? 4000 : 2000}
                      placeholder="仅用于当前任务；不会带入下一条"
                    />
                  </label>
                  {task.work && snapshot && (
                    <label className="review-reason">
                      决定理由代码
                      <input
                        value={reasonCode}
                        disabled={busy}
                        onChange={(e) => setReasonCode(e.target.value)}
                      />
                    </label>
                  )}
                  <div className="review-actions">
                    {task.comment && (
                      <>
                        <button
                          className="review-primary"
                          disabled={busy || state !== "ready"}
                          onClick={() =>
                            void decideComment(task.comment!.id, "approve")
                          }
                        >
                          批准评论
                        </button>
                        <button
                          disabled={busy || state !== "ready"}
                          onClick={() =>
                            void decideComment(task.comment!.id, "reject")
                          }
                        >
                          拒绝评论
                        </button>
                      </>
                    )}
                    {task.report && (
                      <>
                        <button
                          disabled={busy || state !== "ready"}
                          onClick={() =>
                            void decideReport(task.report!.id, "escalate")
                          }
                        >
                          升级处理
                        </button>
                        <button
                          disabled={busy || state !== "ready"}
                          onClick={() =>
                            void decideReport(task.report!.id, "dismiss")
                          }
                        >
                          驳回举报
                        </button>
                        <button
                          className="review-danger"
                          disabled={busy || state !== "ready"}
                          onClick={() =>
                            void decideReport(task.report!.id, "take_down")
                          }
                        >
                          下架作品
                        </button>
                      </>
                    )}
                    {task.commentReport && (
                      <>
                        <button
                          disabled={busy || state !== "ready"}
                          onClick={() =>
                            void decideCommentReport(
                              task.commentReport!.id,
                              "dismiss",
                            )
                          }
                        >
                          驳回举报
                        </button>
                        <button
                          className="review-danger"
                          disabled={busy || state !== "ready"}
                          onClick={() =>
                            void decideCommentReport(
                              task.commentReport!.id,
                              "take_down",
                            )
                          }
                        >
                          下架评论
                        </button>
                      </>
                    )}
                    {task.appeal && (
                      <>
                        <button
                          className="review-primary"
                          disabled={
                            busy || state !== "ready" || !privateNote.trim()
                          }
                          onClick={() =>
                            void decideAppeal(task.appeal!.id, "upheld")
                          }
                        >
                          支持申诉
                        </button>
                        <button
                          disabled={
                            busy || state !== "ready" || !privateNote.trim()
                          }
                          onClick={() =>
                            void decideAppeal(task.appeal!.id, "denied")
                          }
                        >
                          驳回申诉
                        </button>
                      </>
                    )}
                    {task.work && snapshot && selected && (
                      <>
                        {selected.status === "submitted" && (
                          <button
                            className="review-primary"
                            disabled={busy || state !== "ready"}
                            onClick={() => void decide("begin_review")}
                          >
                            开始人工审核
                          </button>
                        )}
                        {selected.status === "human_review" && (
                          <>
                            <button
                              className="review-primary"
                              disabled={busy || state !== "ready"}
                              onClick={() => void decide("approve")}
                            >
                              批准此修订
                            </button>
                            <button
                              disabled={busy || state !== "ready"}
                              onClick={() => void decide("needs_changes")}
                            >
                              要求修改
                            </button>
                            <button
                              className="review-danger"
                              disabled={busy || state !== "ready"}
                              onClick={() => void decide("reject")}
                            >
                              拒绝投稿
                            </button>
                          </>
                        )}
                        {selected.status === "approved" && (
                          <button
                            className="review-primary"
                            disabled={busy || state !== "ready"}
                            onClick={() => void decide("publish")}
                          >
                            发布已批准修订
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </main>
  );
}

export function ReviewPage() {
  return (
    <AuthGate>
      {(session) =>
        isWebsiteSession(session) ? (
          <p>
            请在<a href="https://storyforge-lab.com/manage/">熔炉管理后台</a>
            处理审核。
          </p>
        ) : (
          <ReviewerGate key={session.user.id} session={session}>
            {(verified) => <ReviewWorkspace session={verified} />}
          </ReviewerGate>
        )
      }
    </AuthGate>
  );
}
