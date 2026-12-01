import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const buildId = Date.now().toString(36)

const buildVersionPlugin: Plugin = {
  name: 'build-version',
  configureServer(server) {
    server.middlewares.use('/version.json', (_request, response) => {
      response.setHeader('Content-Type', 'application/json; charset=utf-8')
      response.setHeader('Cache-Control', 'no-store')
      response.end(JSON.stringify({ version: buildId }))
    })
  },
  transformIndexHtml(html) {
    return html.replace('__ERP_BUILD_ID__', buildId)
  },
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'version.json',
      source: JSON.stringify({ version: buildId }),
    })
  },
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), buildVersionPlugin],
})
