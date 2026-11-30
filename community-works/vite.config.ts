import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
let unifiedAccounts = false

export default defineConfig({
  base: '/community-works/',
  plugins: [react(), { name: 'community-account-build-marker', configResolved(config) {
    unifiedAccounts = config.env.VITE_COMMUNITY_ACCOUNTS_REQUIRED === '1'
  }, transformIndexHtml(html) {
    return unifiedAccounts
      ? html.replace('</head>', '<meta name="storyforge-account-mode" content="unified"></head>') : html
  } }],
})
