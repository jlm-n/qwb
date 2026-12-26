import { sessionErrorMessage } from '@/lib/sessionDiagnostics'
import { Alert, Button } from '@heroui/react'

export function SessionCheckError({ error, retry }: { error: unknown; retry: () => Promise<void> }) {
	return (
		<div className="flex flex-col items-start gap-3">
			<Alert color="danger" variant="flat" hideIcon={true} description={sessionErrorMessage(error)} />
			<Button onPress={retry}>Retry</Button>
		</div>
	)
}
