import { test, expect, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
const uid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', csrf = 's'.repeat(43)
async function account(page: Page) {
  await page.addInitScript(() => localStorage.setItem('author-local-draft', 'must survive login changes'))
  await page.route('**/account/session', route => route.fulfill({ json: { authenticated: true, userId: uid, csrf, expiresAt: Date.now() + 60000 } }))
  await page.route('**/api/community/v1/social**', route => route.fulfill({ json: { items: [], balance: 0, claimed: false, day: '2026-11-30' } }))
}
test('website login reads and mutates own submissions with CSRF, without storing a provider token', async ({ page }) => {
  await account(page)
  let withdrawn = false
  await page.route('**/api/community/v1/my-submissions', route => {
    expect(route.request().headers().authorization).toBeUndefined()
    return route.fulfill({ json: { items: [{ id: uid, kind: 'novel', status: withdrawn ? 'withdrawn' : 'published', sha256: 'a'.repeat(64) }] } })
  })
  await page.route('**/api/community/v1/appeals', route => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/community/v1/submission-action', route => {
    expect(route.request().headers()['x-csrf-token']).toBe(csrf)
    expect(route.request().headers().authorization).toBeUndefined()
    expect(route.request().postDataJSON()).toEqual({ submissionId: uid, revisionSha256: 'a'.repeat(64), action: 'withdraw' })
    withdrawn = true; return route.fulfill({ json: { status: 'withdrawn' } })
  })
  await page.goto('/community-works/me')
  await expect(page.getByText('已登录 StoryForge', { exact: true })).toBeVisible()
  await expect(page.getByLabel('邮箱', { exact: true })).toHaveCount(0)
  page.on('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: '撤回投稿' }).click()
  await expect(page.getByText('已撤回', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('storyforge-community-works-auth-v1'))).toBeNull()
  expect(await page.evaluate(() => localStorage.getItem('author-local-draft'))).toBe('must survive login changes')
})
test('website account submits a signed private upload and retries the receipt without a second login', async ({ page }) => {
  await account(page)
  const sid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', receipt = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const path = uid + '/' + sid + '/snapshot.json'
  let allocations = 0, uploads = 0, finishes = 0
  let manifest: { sha256: string; byteLength: number }
  await page.route('**/api/community/v1/upload-sessions', route => {
    allocations++; manifest = route.request().postDataJSON()
    expect(route.request().headers()['x-csrf-token']).toBe(csrf)
    expect(route.request().headers().authorization).toBeUndefined()
    return route.fulfill({ status: 201, json: { sessionId: sid, objectPath: path, token: 'fixture', ...manifest } })
  })
  await page.route('https://community-fixture.invalid/storage/v1/object/upload/sign/**', route => {
    uploads++; const bytes = route.request().postDataBuffer()!
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(manifest.sha256)
    expect(bytes.length).toBe(manifest.byteLength)
    return route.fulfill({ json: { Key: 'community-intake/' + path } })
  })
  await page.route('**/api/community/v1/submissions', route => {
    finishes++; expect(route.request().headers()['x-csrf-token']).toBe(csrf)
    expect(route.request().headers().authorization).toBeUndefined()
    return finishes === 1 ? route.abort('failed') : route.fulfill({ json: { submissionId: receipt, status: 'submitted' } })
  })
  await page.goto('/community-works/submit')
  await page.getByLabel('公开笔名').fill('Synthetic author')
  await page.getByLabel('作品名称').fill('Synthetic work')
  await page.getByLabel('章节正文').fill('Synthetic browser test content.')
  await page.getByRole('button', { name: '预览投稿' }).click()
  const submit = page.getByRole('button', { name: '确认并提交待审' })
  await expect(submit).toBeDisabled(); expect(allocations).toBe(0)
  await page.getByRole('checkbox').check(); await submit.click()
  await expect(page.getByRole('alert')).toContainText('连接中断')
  await submit.click(); await expect(page.getByText('编号：' + receipt)).toBeVisible()
  expect([allocations, uploads, finishes]).toEqual([1, 1, 2])
  expect(await page.evaluate(() => localStorage.getItem('storyforge-community-works-auth-v1'))).toBeNull()
})
test('account outage fails closed and website identity does not unlock review or an email form', async ({ page }) => {
  await account(page)
  await page.goto('/community-works/review')
  await expect(page.getByRole('link', { name: '熔炉管理后台' })).toBeVisible()
  await expect(page.getByRole('button', { name: '启用身份验证器' })).toHaveCount(0)
  await page.route('**/account/session', route => route.fulfill({ status: 503, json: { error: 'ACCOUNT_UNAVAILABLE' } }))
  await page.goto('/community-works/submit')
  await expect(page.getByText('账号服务暂时无法连接，请重试。')).toBeVisible()
  await expect(page.getByLabel('作品名称')).toHaveCount(0)
  await page.route('**/account/session', route => route.fulfill({ json: { authenticated: false } }))
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.getByRole('link', { name: '前往登录' })).toHaveAttribute('href', '/account/start?return=%2Fcommunity-works%2Fsubmit')
})
