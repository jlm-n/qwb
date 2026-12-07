import { sessionErrorMessage } from '@/lib/sessionDiagnostics'
import { Button } from '@heroui/react'

export function SessionCheckError({ error, retry }: { error: unknown; retry: () => Promise<void> }) {
	return (
		<div className="flex flex-col items-start gap-3">
			<p role="alert" className="text-small text-danger">
				{sessionErrorMessage(error)}
			</p>
			<Button onPress={retry}>Retry</Button>
		</div>
	)
}
