import { useState } from 'react'
import ConnectProviderDialog from '@/components/providers/ConnectProviderDialog'
import { ConnectorSection, type DialogState } from '@/components/providers/Connectors'
import { SettingsFrame, SettingsSection } from '@/components/settings/SettingsFrame'
import { EmptyState } from '@/components/ui/Card'
import { Loading } from '@/components/ui/Spinner'
import PhoneText from '@/components/ui/PhoneText'
import { useAgentCatalog, useCredentials } from '@/hooks/useProviders'

export default function AgentsSettings() {
  const agents = useAgentCatalog()
  const credentials = useCredentials()
  const [dialog, setDialog] = useState<DialogState>(null)

  return (
    <SettingsFrame
      title="Agents"
      description={
        <PhoneText phone="On your own API key or subscription.">
          The coding agent that does the work, on your own API key or subscription.
        </PhoneText>
      }
    >
      {agents.isLoading || credentials.isLoading ? (
        <Loading className="py-24" />
      ) : agents.isError || credentials.isError ? (
        <EmptyState title="Couldn't load agents" description="Refresh the page to try again." />
      ) : (
        <SettingsSection>
          <ConnectorSection
            kind="AGENT"
            catalog={agents.data!}
            credentials={credentials.data!.filter((c) => c.kind === 'AGENT')}
            sandboxes={[]}
            onOpen={setDialog}
          />
        </SettingsSection>
      )}
      <ConnectProviderDialog
        provider={dialog?.connector ?? null}
        kind="AGENT"
        credential={dialog?.credential}
        onClose={() => setDialog(null)}
      />
    </SettingsFrame>
  )
}
