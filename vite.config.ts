import path from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { FALLBACK_ICON_ATTR, KOI_ICON } from './src/lib/sceneIcons'

const devProxyTarget = process.env.VITE_DEV_PROXY_TARGET || 'https://localhost:8787'

/**
 * Declares the theme's icon in the page itself. Without one, a browser asks
 * /favicon.ico on its own before the app runs, and behind Cloudflare Access that
 * can come back as the sign-in page's icon. The mark keeps it from being read as
 * the admin's favicon, which the hub writes over it.
 */
const defaultIcon = (): Plugin => ({
  name: 'glyphscape-default-icon',
  transformIndexHtml: () => [
    { tag: 'link', attrs: { rel: 'icon', href: KOI_ICON, [FALLBACK_ICON_ATTR]: '1' }, injectTo: 'head' },
  ],
})

/**
 * Nezha serves the template from its own origin under `/` (and `/server/:id`),
 * so the page loads `config.js` next to the built assets before the app runs.
 */
const nezhaPage = (): Plugin => ({
  name: 'glyphscape-nezha-page',
  transformIndexHtml: (html) => ({
    html: html.replace('<title>CF Server Monitor</title>', '<title>Nezha Monitor</title>'),
    tags: [{ tag: 'script', attrs: { src: '/config.js' }, injectTo: 'head-prepend' }],
  }),
})

export default defineConfig(({ mode }) => {
  const nezha = mode === 'nezha'
  return {
    base: nezha ? '/' : './',
    // CFSM serves flags and OS icons itself; Nezha has no such routes, so the Nezha build bundles them.
    publicDir: nezha ? 'public' : false,
    plugins: [react(), tailwindcss(), defaultIcon(), ...(nezha ? [nezhaPage()] : [])],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src')
      }
    },
    build: {
      outDir: 'dist',
      assetsDir: 'assets',
      emptyOutDir: true,
      sourcemap: false,
      chunkSizeWarningLimit: 900
    },
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: devProxyTarget,
          changeOrigin: true,
          secure: false,
          ws: true
        },
        // Nezha has no flag/OS-icon routes; in the Nezha build they are served from `public/` locally.
        ...(nezha
          ? {}
          : {
              '/flags': {
                target: devProxyTarget,
                changeOrigin: true,
                secure: false
              },
              '/os-icons': {
                target: devProxyTarget,
                changeOrigin: true,
                secure: false
              }
            })
      }
    }
  }
})
