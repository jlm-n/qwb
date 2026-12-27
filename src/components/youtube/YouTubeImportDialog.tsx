import { MediaError } from '@/components/library/mediaStatus'
import { Button, Chip, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Textarea } from '@heroui/react'
import { useState } from 'react'
import { type YouTubeImportInput, type YouTubeImportPreview, type YouTubeImportSummary, requestYouTube, useYouTubeAction } from './api.ts'

const importStates = {
	ready: { label: 'Ready to import', color: 'success' },
	existing: { label: 'Already added', color: 'default' },
	duplicate: { label: 'Duplicate', color: 'default' },
	unsupported: { label: 'Unsupported', color: 'warning' },
	invalid: { label: 'Invalid', color: 'danger' },
} as const

function ImportField({
	label,
	value,
	maxBytes,
	disabled,
	onChange,
	onError,
}: {
	label: string
	value: string
	maxBytes: number
	disabled: boolean
	onChange: (value: string) => void
	onError: (message: string) => void
}) {
	async function readFile(file: File) {
		if (file.size > maxBytes) {
			onError(`${label} must be ${maxBytes >= 1024 ** 2 ? `${maxBytes / 1024 ** 2} MiB` : `${maxBytes / 1024} KiB`} or smaller.`)
			return
		}
		try {
			onChange(await file.text())
		} catch {
			onError(`Could not read the file for ${label.toLocaleLowerCase()}.`)
		}
	}
	return (
		<div className="space-y-2">
			<Textarea label={label} value={value} onValueChange={onChange} minRows={2} maxRows={6} isDisabled={disabled} />
			<input
				aria-label={`Choose file for ${label.toLocaleLowerCase()}`}
				className="w-full text-small text-default-600 file:me-2 file:rounded-small file:border-0 file:bg-default-100 file:px-2 file:py-1 file:text-foreground"
				type="file"
				disabled={disabled}
				onChange={(event) => {
					const file = event.currentTarget.files?.[0]
					event.currentTarget.value = ''
					if (file) {
						readFile(file)
					}
				}}
			/>
		</div>
	)
}

function ImportPreview({ preview }: { preview: YouTubeImportPreview }) {
	const { archive, sources } = preview
	const readyCount = sources.filter(({ status }) => status === 'ready').length
	return (
		<section className="space-y-2" aria-label="Import preview">
			<output className="text-small">
				{readyCount.toLocaleString()} {readyCount === 1 ? 'source' : 'sources'} ready to import
			</output>
			<p className="text-tiny text-default-600">New sources start paused.</p>
			<dl className="grid grid-cols-2 gap-2 rounded-medium bg-default-100 px-3 py-2 text-small sm:grid-cols-4">
				{[
					['New archive IDs', archive.valid - archive.existing],
					['Already archived', archive.existing],
					['Duplicate archive IDs', archive.duplicates],
					['Ignored archive lines', archive.ignored],
				].map(([label, count]) => (
					<div key={label}>
						<dt className="text-tiny text-default-600">{label}</dt>
						<dd className="tabular-nums">{count.toLocaleString()}</dd>
					</div>
				))}
			</dl>
			<ul className="divide-y divide-divider">
				{sources.map((source) => (
					<li key={source.line} className="flex flex-wrap items-center justify-between gap-2 py-2 text-small">
						<div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
							<p className="font-medium">{source.label || source.url || `Line ${source.line}`}</p>
							<p className="text-tiny text-default-600">
								Line {source.line}
								{source.paused && ' · Commented out in script'}
								{source.status === 'ready' && ` · ${source.limit} videos per check`}
							</p>
						</div>
						<Chip size="sm" variant="flat" color={importStates[source.status].color}>
							{importStates[source.status].label}
						</Chip>
					</li>
				))}
			</ul>
		</section>
	)
}

export function YouTubeImportDialog({ onClose, onImported }: { onClose: () => void; onImported: (summary: YouTubeImportSummary) => void }) {
	const [input, setInput] = useState<YouTubeImportInput>({ script: '', archive: '' })
	const [previewResult, setPreviewResult] = useState<{ input: YouTubeImportInput; preview: YouTubeImportPreview }>()
	const [fileError, setFileError] = useState<string>()
	const inspect = useYouTubeAction()
	const apply = useYouTubeAction()
	const working = inspect.pending || apply.pending
	const preview = previewResult?.input === input ? previewResult.preview : undefined
	const hasChanges = Boolean(
		preview && (preview.sources.some(({ status }) => status === 'ready') || preview.archive.valid > preview.archive.existing)
	)

	function update(field: keyof YouTubeImportInput, value: string) {
		setInput((current) => ({ ...current, [field]: value }))
		setPreviewResult(undefined)
		setFileError(undefined)
	}

	async function previewImport() {
		setFileError(undefined)
		const result = await inspect.run((signal) => requestYouTube<YouTubeImportPreview>('import/preview', 'POST', signal, input))
		setPreviewResult(result ? { input, preview: result } : undefined)
	}

	async function applyImport() {
		if (!hasChanges) {
			return
		}
		const result = await apply.run((signal) => requestYouTube<YouTubeImportSummary>('import/apply', 'POST', signal, input))
		if (result) {
			onImported(result)
		}
	}

	return (
		<Modal
			isOpen={true}
			onClose={onClose}
			size="2xl"
			scrollBehavior="inside"
			isDismissable={!apply.pending}
			isKeyboardDismissDisabled={apply.pending}
			hideCloseButton={apply.pending}
		>
			<ModalContent>
				<ModalHeader>Import YouTube sources and archive</ModalHeader>
				<ModalBody>
					<ImportField
						label="Source script"
						value={input.script}
						maxBytes={256 * 1024}
						disabled={working}
						onChange={(value) => update('script', value)}
						onError={setFileError}
					/>
					<ImportField
						label="yt-dlp download archive"
						value={input.archive}
						maxBytes={4 * 1024 ** 2}
						disabled={working}
						onChange={(value) => update('archive', value)}
						onError={setFileError}
					/>
					<MediaError message={fileError ?? apply.error ?? inspect.error} />
					{preview && <ImportPreview preview={preview} />}
				</ModalBody>
				<ModalFooter>
					<Button variant="flat" onPress={onClose} isDisabled={apply.pending}>
						Cancel
					</Button>
					<Button
						variant="flat"
						onPress={previewImport}
						isLoading={inspect.pending}
						isDisabled={apply.pending || !(input.script.trim() || input.archive.trim())}
					>
						Preview import
					</Button>
					<Button color="primary" onPress={applyImport} isLoading={apply.pending} isDisabled={!hasChanges || inspect.pending}>
						Import
					</Button>
				</ModalFooter>
			</ModalContent>
		</Modal>
	)
}
