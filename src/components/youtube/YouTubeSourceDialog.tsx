import { MediaError } from '@/components/library/mediaStatus'
import { Button, Form, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Select, SelectItem, Switch } from '@heroui/react'
import { useState } from 'react'
import {
	type YouTubeSource,
	type YouTubeSourceInput,
	requestYouTube,
	useYouTubeAction,
	youTubeIntervalUnits,
	youTubeSourceName,
} from './api.ts'

const maxIntervalSeconds = 31_536_000

function initialIntervalUnit(seconds: number) {
	return seconds
		? (youTubeIntervalUnits.find((option) => seconds % option.seconds === 0) ?? youTubeIntervalUnits[3])
		: youTubeIntervalUnits[1]
}

export function YouTubeSourceDialog({
	source,
	onClose,
	onSaved,
}: { source?: YouTubeSource; onClose: () => void; onSaved: (source: YouTubeSource) => void }) {
	const [url, setUrl] = useState(source?.url ?? '')
	const [label, setLabel] = useState(source?.label ?? '')
	const [limit, setLimit] = useState(String(source?.limit ?? 3))
	const [paused, setPaused] = useState(source?.paused ?? true)
	const savedInterval = source?.intervalSeconds ?? 0
	const [unit, setUnit] = useState(() => initialIntervalUnit(savedInterval))
	const [frequency, setFrequency] = useState(() => String(savedInterval / initialIntervalUnit(savedInterval).seconds))
	const save = useYouTubeAction()
	const parsedLimit = Number(limit)
	const validLimit = Number.isInteger(parsedLimit) && parsedLimit >= 1 && parsedLimit <= 100
	const intervalSeconds = Number(frequency) * unit.seconds
	const validInterval =
		frequency !== '' && Number.isInteger(Number(frequency)) && intervalSeconds >= 0 && intervalSeconds <= maxIntervalSeconds
	const canSave = Boolean(url.trim()) && validLimit && validInterval

	async function submit() {
		if (!canSave) {
			return
		}
		const input: YouTubeSourceInput = {
			url: url.trim(),
			label: label.trim(),
			limit: parsedLimit,
			paused,
			intervalSeconds,
		}
		const updated = await save.run((signal) =>
			requestYouTube<YouTubeSource>(source ? `sources/${source.id}` : 'sources', source ? 'PATCH' : 'POST', signal, input)
		)
		if (updated) {
			onSaved(updated)
		}
	}

	return (
		<Modal
			isOpen={true}
			onClose={onClose}
			scrollBehavior="inside"
			isDismissable={!save.pending}
			isKeyboardDismissDisabled={save.pending}
			hideCloseButton={save.pending}
		>
			<ModalContent>
				<ModalHeader>{source ? 'Edit YouTube source' : 'Add YouTube source'}</ModalHeader>
				<Form
					className="w-full"
					validationBehavior="native"
					onSubmit={(event) => {
						event.preventDefault()
						submit()
					}}
				>
					<ModalBody className="w-full">
						<Input
							label="YouTube URL"
							placeholder="https://www.youtube.com/@channel"
							description="A channel or playlist URL."
							type="url"
							value={url}
							onValueChange={setUrl}
							isRequired={true}
							isDisabled={save.pending}
						/>
						<Input label="Label" value={label} onValueChange={setLabel} isDisabled={save.pending} />
						<Input
							label="Video discovery limit"
							min={1}
							max={100}
							type="number"
							value={limit}
							onValueChange={setLimit}
							isRequired={true}
							isDisabled={save.pending}
						/>
						<Switch isSelected={paused} onValueChange={setPaused} isDisabled={save.pending} size="sm">
							Paused
						</Switch>
						<div className="space-y-2">
							<div className="flex items-start gap-2">
								<Input
									label="Automatic download frequency"
									className="min-w-0 flex-1"
									description="Use 0 for manual checks only."
									type="number"
									min={0}
									max={Math.floor(maxIntervalSeconds / unit.seconds)}
									step={1}
									value={frequency}
									onValueChange={setFrequency}
									isRequired={true}
									isDisabled={save.pending}
								/>
								<Select
									label="Frequency unit"
									className="w-28 shrink-0"
									selectedKeys={[unit.unit]}
									disallowEmptySelection={true}
									isDisabled={save.pending}
									onChange={(event) => {
										const option = youTubeIntervalUnits.find((candidate) => candidate.unit === event.target.value)
										if (option) {
											setUnit(option)
										}
									}}
								>
									{youTubeIntervalUnits.map((option) => (
										<SelectItem key={option.unit}>{option.name}</SelectItem>
									))}
								</Select>
							</div>
							{intervalSeconds > 0 && (
								<p className="text-tiny text-default-600">
									Enable the source and assign a local folder to start automatic checks. The first check records existing
									videos.
								</p>
							)}
						</div>
						<MediaError message={save.error} />
					</ModalBody>
					<ModalFooter className="w-full">
						<Button variant="flat" onPress={onClose} isDisabled={save.pending}>
							Cancel
						</Button>
						<Button color="primary" type="submit" isLoading={save.pending} isDisabled={!canSave}>
							{source ? 'Save changes' : 'Add source'}
						</Button>
					</ModalFooter>
				</Form>
			</ModalContent>
		</Modal>
	)
}

export function RemoveYouTubeSourceDialog({
	source,
	onClose,
	onRemoved,
}: { source: YouTubeSource; onClose: () => void; onRemoved: () => void }) {
	const remove = useYouTubeAction()

	async function removeSource() {
		const removed = await remove.run(async (signal) => {
			const path = `sources/${source.id}`
			const query = source.localFolder ? new URLSearchParams({ folder: source.localFolder }) : undefined
			await requestYouTube(query ? `${path}?${query}` : path, 'DELETE', signal)
			return true
		})
		if (removed) {
			onRemoved()
		}
	}

	return (
		<Modal
			isOpen={true}
			onClose={onClose}
			isDismissable={!remove.pending}
			isKeyboardDismissDisabled={remove.pending}
			hideCloseButton={remove.pending}
		>
			<ModalContent>
				<ModalHeader>Remove YouTube source</ModalHeader>
				<ModalBody>
					<p className="[overflow-wrap:anywhere]">
						Remove <strong>{youTubeSourceName(source)}</strong> from YouTube sources?
					</p>
					{source.localFolder && (
						<p className="[overflow-wrap:anywhere]">
							This permanently deletes the folder <strong>{source.localFolder}</strong> and everything inside it.
						</p>
					)}
					<MediaError message={remove.error} />
				</ModalBody>
				<ModalFooter>
					<Button variant="flat" onPress={onClose} isDisabled={remove.pending}>
						Cancel
					</Button>
					<Button color="danger" isLoading={remove.pending} onPress={removeSource}>
						{source.localFolder ? 'Delete source and files' : 'Remove source'}
					</Button>
				</ModalFooter>
			</ModalContent>
		</Modal>
	)
}
