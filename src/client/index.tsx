/** DSH Browser client entry — mounts only 2 native slots: Live Orca Monitor & Local AI Tools Settings. */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { AgentsSettings } from './agents-settings.tsx'
import { OrcaView } from './orca-view.tsx'

type ClientContext = Context & { connection: ConnectionHandle }

export const inject = ['slots', 'connection']

export function apply(ctx: ClientContext): void {
  ctx.slots.inject('conversation.view', () =>
    ctx.slots.register(
      {
        name: 'conversation.view',
        id: 'dsh-orca-progress',
        order: 40,
        label: 'Orca 进度',
        inject: (sessionId: string) => ({ orcaSessionId: sessionId as SessionId }),
      },
      ({ orcaSessionId }: { orcaSessionId: SessionId }) => (
        <OrcaView key={orcaSessionId} connection={ctx.connection} sessionId={orcaSessionId} />
      ),
    ),
  )

  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: 'dsh-orca-agents',
        order: 85,
        label: '本机 AI 工具',
      },
      () => <AgentsSettings connection={ctx.connection} />,
    ),
  )
}
