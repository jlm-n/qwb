import { type PatreonSource, type PatreonSourceInput, requestPatreon, usePatreonAction } from '@/api/patreon'
import { MediaError } from '@/components/library/mediaStatus'
import { Button, Form, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Select, SelectItem, Switch } from '@heroui/react'
import { useState } from 'react'

const maxInterval = 31_536_000
const creatorPath = /^\/(?:(?:c|cw)\/)?[a-z0-9_][a-z0-9_-]{0,119}(?:\/posts)?\/?$/i
const campaignPath = /^\/(?:m|api\/campaigns)\/[1-9]\d{0,19}(?:\/posts)?\/?$/
const postPath = /^\/posts(?:\/|$)/i
const intervalUnits = [
	{ value: 86_400, label: 'Days' },
	{ value: 3_600, label: 'Hours' },
	{ value: 60, label: 'Minutes' },
	{ value: 1, label: 'Seconds' },
]

function initialUnit(seconds: number) {
	return seconds ? (intervalUnits.find(({ value }) => seconds % value === 0)?.value ?? 1) : 3_600
}

function isPatreonUrl(value: string) {
	try {
		const url = new URL(value)
		return (
			url.protocol === 'https:' &&
			['www.patreon.com', 'patreon.com'].includes(url.host) &&
			!url.username &&
			!url.password &&
			(creatorPath.test(url.pathname) || campaignPath.test(url.pathname)) &&
			!postPath.test(url.pathname)
		)
	} catch {
		return false
	}
}

export function PatreonSourceDialog({
	source,
	onSaved,
	onClose,
}: { source?: PatreonSource; onSaved: (source: PatreonSource) => void; onClose: () => void }) {
	const [url, setUrl] = useState(source?.url ?? '')
	const [label, setLabel] = useState(source?.label ?? '')
	const [folder, setFolder] = useState(source?.folder ?? '')
	const [paused, setPaused] = useState(source?.paused ?? true)
	const [limit, setLimit] = useState(String(source?.limit ?? 10))
	const seconds = source?.intervalSeconds ?? 0
	const [unit, setUnit] = useState(() => initialUnit(seconds))
	const [interval, setIntervalValue] = useState(() => String(seconds / initialUnit(seconds)))
	const save = usePatreonAction()
	const pending = Boolean(save.working)
	const intervalSeconds = Number(interval) * unit
	const postLimit = Number(limit)
	const validUrl = isPatreonUrl(url.trim())
	const valid =
		validUrl &&
		Number.isInteger(postLimit) &&
		postLimit >= 1 &&
		postLimit <= 100 &&
		interval !== '' &&
		Number.isInteger(Number(interval)) &&
		intervalSeconds >= 0 &&
		intervalSeconds <= maxInterval

	async function submit() {
		if (!valid) {
			return
		}
		const input: PatreonSourceInput = {
			url: url.trim(),
			label: label.trim(),
			folder: folder.trim(),
			paused,
			limit: postLimit,
			intervalSeconds,
		}
		const result = await save.run('save', (signal) =>
			requestPatreon<PatreonSource>(source ? `sources/${source.id}` : 'sources', source ? 'PATCH' : 'POST', signal, input)
		)
		if (result) {
			onSaved(result)
		}
	}

	return (
		<Modal
			isOpen={true}
			onClose={onClose}
			scrollBehavior="inside"
			isDismissable={!pending}
			isKeyboardDismissDisabled={pending}
			hideCloseButton={pending}
		>
			<ModalContent>
				<ModalHeader>{source ? 'Edit Patreon source' : 'Add Patreon source'}</ModalHeader>
				<Form
					className="min-h-0 w-full flex-1"
					validationBehavior="native"
					onSubmit={(event) => {
						event.preventDefault()
						submit()
					}}
				>
					<ModalBody className="min-h-0 w-full">
						<Input
							label="Patreon URL"
							type="url"
							placeholder="https://www.patreon.com/c/creator/posts"
							description="A Patreon creator page."
							value={url}
							onValueChange={setUrl}
							isReadOnly={Boolean(source)}
							isDisabled={pending}
							isRequired={true}
							isInvalid={Boolean(url.trim()) && !validUrl}
							errorMessage="Enter a Patreon creator URL."
						/>
						<Input label="Label" value={label} onValueChange={setLabel} maxLength={200} isDisabled={pending} />
						<Input
							label="Download folder"
							description="A relative path under the Patreon media directory."
							value={folder}
							onValueChange={setFolder}
							isDisabled={pending}
						/>
						<Input
							label="Post discovery limit"
							type="number"
							min={1}
							max={100}
							value={limit}
							onValueChange={setLimit}
							isRequired={true}
							isDisabled={pending}
						/>
						<div className="flex items-start gap-2">
							<Input
								label="Automatic refresh interval"
								className="min-w-0 flex-1"
								description="Use 0 for manual refreshes only."
								type="number"
								min={0}
								step={1}
								max={Math.floor(maxInterval / unit)}
								value={interval}
								onValueChange={setIntervalValue}
								isRequired={true}
								isDisabled={pending}
							/>
							<Select
								label="Interval unit"
								className="w-28 shrink-0"
								selectedKeys={[String(unit)]}
								disallowEmptySelection={true}
								isDisabled={pending}
								onChange={(event) => {
									if (event.target.value) {
										setUnit(Number(event.target.value))
									}
								}}
							>
								{intervalUnits.map(({ value, label }) => (
									<SelectItem key={String(value)}>{label}</SelectItem>
								))}
							</Select>
						</div>
						<Switch isSelected={!paused} onValueChange={(enabled) => setPaused(!enabled)} isDisabled={pending} size="sm">
							Automatic downloads enabled
						</Switch>
						{!paused && intervalSeconds > 0 && (
							<p className="text-tiny text-default-600">
								The first scheduled refresh records existing posts. Later refreshes queue newly discovered posts.
							</p>
						)}
						<MediaError message={save.error} />
					</ModalBody>
					<ModalFooter className="w-full shrink-0">
						<Button variant="flat" onPress={onClose} isDisabled={pending}>
							Cancel
						</Button>
						<Button color="primary" type="submit" isLoading={pending} isDisabled={!valid}>
							{source ? 'Save changes' : 'Add source'}
						</Button>
					</ModalFooter>
				</Form>
			</ModalContent>
		</Modal>
	)
}
