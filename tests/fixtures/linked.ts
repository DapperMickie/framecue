import type { ElectronApplication, Page } from '@playwright/test'

interface Exchange {
  signIns: number
  uploads: { length: number; header: number[] }[]
  messages: { tool: string; args: Record<string, unknown> }[]
}

type Host = typeof globalThis & { framecueTest: Exchange }

// Exercise the real Electron IPC, SDK, PKCE callback, file read and send code.
// Replace only the HTTPS peer and the browser. No real T3 traffic or prompts.
export async function simulateLinkedHost(app: ElectronApplication, page: Page) {
  await app.evaluate(({ shell }) => {
    const origin = 'https://studio.example.invalid'
    const state: Exchange = { signIns: 0, uploads: [], messages: [] }
    ;(globalThis as Host).framecueTest = state
    const loopback = globalThis.fetch
    shell.openExternal = async (value) => {
      const url = new URL(value)
      if (url.origin !== origin || url.pathname !== '/oauth/mcp/authorize')
        throw Error('Wrong authorization address')
      const callback = new URL(url.searchParams.get('redirect_uri')!)
      if (callback.hostname !== '127.0.0.1' || callback.pathname !== '/callback')
        throw Error('Unexpected callback')
      state.signIns++
      callback.search = new URLSearchParams({
        state: url.searchParams.get('state')!,
        code: 'synthetic-code',
        iss: origin,
      }).toString()
      const response = await loopback(callback, { redirect: 'error' })
      if (!response.ok) throw Error('Callback rejected')
      await response.body?.cancel()
    }
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.origin !== origin) throw Error('Unexpected external request')
      const path = url.pathname
      if (path.startsWith('/.well-known/oauth-protected-resource'))
        return Response.json({ resource: origin + '/mcp', authorization_servers: [origin] })
      if (path === '/.well-known/oauth-authorization-server')
        return Response.json({
          issuer: origin,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          authorization_endpoint: origin + '/oauth/mcp/authorize',
          registration_endpoint: origin + '/oauth/mcp/register',
          token_endpoint: origin + '/oauth/mcp/token',
          token_endpoint_auth_methods_supported: ['none'],
        })
      if (path === '/oauth/mcp/register')
        return Response.json(
          { ...JSON.parse(String(init?.body)), client_id: 'studio-fixture' },
          { status: 201 },
        )
      if (path === '/oauth/mcp/token')
        return Response.json({ access_token: 'synthetic', token_type: 'Bearer', expires_in: 3600 })
      if (path === '/attachments/video') {
        if (init?.method !== 'POST' || !(init.body instanceof Blob)) throw Error('Missing video')
        const bytes = new Uint8Array(await init.body.arrayBuffer())
        state.uploads.push({ length: bytes.length, header: [...bytes.slice(0, 4)] })
        return Response.json({ ok: true })
      }
      if (path !== '/mcp') throw Error('Unknown test endpoint')
      if (init?.method === 'GET') return new Response(null, { status: 405 })
      const { id, method, params } = JSON.parse(String(init?.body))
      const answer = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result })
      if (method === 'initialize')
        return answer({
          protocolVersion: params.protocolVersion,
          serverInfo: { name: 'T3 fixture', version: '1' },
          capabilities: { tools: {} },
        })
      if (method.startsWith('notifications/')) return new Response(null, { status: 202 })
      const result = (structuredContent: unknown) => answer({ content: [], structuredContent })
      const projectId = 'p-main'
      const threadId = 'remote-thread'
      const tool = params.name
      const args = params.arguments
      switch (tool) {
        case 't3_environment_read':
        case 't3_environment_links':
          return result({ environmentId: 'linked-studio', links: [] })
        case 't3_project_list':
          return result({ projects: [{ id: projectId, title: 'Web storefront' }] })
        case 't3_thread_list':
          return result({
            projectId,
            threads: [
              { projectId, threadId, title: 'Checkout review', model: 'gpt-6.3-astra', status: 'idle' },
              { projectId, threadId: 'pending', title: 'Needs an answer', status: 'waiting' },
            ],
          })
        case 't3_attachment_prepare_upload':
          return result({
            attachmentId: 'part-' + state.uploads.length,
            relativeUrl: '/attachments/video',
            expiresAt: Date.now() + 60_000,
          })
        case 't3_thread_launch':
        case 't3_thread_send_attachments':
          state.messages.push({ tool, args })
          return result({ threadId, projectId, messageId: 'msg', runId: 'demo-run', status: 'running' })
        default:
          throw Error('Unexpected T3 test tool')
      }
    }
  })
  // Recreate the isolated profile connection with the simulated fetch function.
  await page.evaluate(async () => window.studio.saveCli((await window.studio.info()).paths))
  return () => app.evaluate(() => (globalThis as Host).framecueTest)
}
