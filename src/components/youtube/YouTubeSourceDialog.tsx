import { MediaError } from '@/components/library/mediaStatus'
import {
	Button,
	Checkbox,
	CheckboxGroup,
	Form,
	Input,
	Modal,
	ModalBody,
	ModalContent,
	ModalFooter,
	ModalHeader,
	Radio,
	RadioGroup,
	Select,
	SelectItem,
	Switch,
	Textarea,
} from '@heroui/react'
import { useState } from 'react'
import {
	type YouTubePlaylist,
	type YouTubeSource,
	type YouTubeSourceInput,
	type YouTubeSyncMode,
	requestYouTube,
	useYouTubeAction,
	youTubeIntervalUnits,
	youTubeSourceName,
} from './api.ts'

const maxIntervalSeconds = 31_536_000
const maxPlaylists = 10
const youTubeHosts = ['www.youtube.com', 'youtube.com', 'm.youtube.com']
const trailingSlash = /\/$/
const playlistId = /^[A-Za-z0-9_-]{2,100}$/
const videoOrPlaylistPath = /^\/(?:watch|playlist|shorts|live|embed)(?:\/|$)/i

function isYouTubeUrl(url: URL) {
	return url.protocol === 'https:' && youTubeHosts.includes(url.host) && !url.username && !url.password
}

function isChannelUrl(value: string) {
	try {
		const url = new URL(value)
		return isYouTubeUrl(url) && url.pathname !== '/' && !videoOrPlaylistPath.test(url.pathname)
	} catch {
		return false
	}
}

function canonicalPlaylistUrl(value: string) {
	try {
		const url = new URL(value)
		const path = url.pathname.replace(trailingSlash, '')
		const ids = url.searchParams.getAll('list')
		if (isYouTubeUrl(url) && (path === '/playlist' || path === '/watch') && ids.length === 1 && playlistId.test(ids[0])) {
			return `https://www.youtube.com/playlist?list=${ids[0]}`
		}
	} catch {
		return undefined
	}
}

function playlistEntries(value: string) {
	return value
		.split('\n')
		.map((entry) => entry.trim())
		.filter(Boolean)
}

type SyncDraft = {
	legacyPlaylist?: string
	standaloneUrl: string
	channelUrl: string
	mode: YouTubeSyncMode
	playlistText: string
	convert: boolean
}

function initialSyncDraft(source?: YouTubeSource): SyncDraft {
	const legacyPlaylist = source?.kind === 'playlist' ? source.url : undefined
	return {
		legacyPlaylist,
		standaloneUrl: legacyPlaylist ?? '',
		channelUrl: legacyPlaylist ? '' : (source?.url ?? ''),
		mode: source?.syncMode ?? 'all',
		playlistText: (source?.playlistUrls ?? (legacyPlaylist ? [legacyPlaylist] : [])).join('\n'),
		convert: false,
	}
}

function syncSelection(draft: SyncDraft) {
	const standalone = !!draft.legacyPlaylist && !draft.convert
	const url = standalone ? draft.standaloneUrl : draft.channelUrl
	const validUrl = standalone ? !!canonicalPlaylistUrl(url) : isChannelUrl(url)
	const mode = draft.convert ? 'playlists' : draft.mode
	const entries = playlistEntries(draft.playlistText).map(canonicalPlaylistUrl)
	const urls = [...new Set(entries.filter((url): url is string => url !== undefined))]
	let error: string | undefined
	if (!entries.every(Boolean)) {
		error = 'Enter a YouTube playlist URL on each line.'
	} else if (urls.length > maxPlaylists) {
		error = `Select up to ${maxPlaylists} playlists.`
	} else if (draft.convert && draft.legacyPlaylist && !urls.includes(draft.legacyPlaylist)) {
		error = 'Keep the original playlist in the selection.'
	}
	return { standalone, url, validUrl, mode, urls, error, usesPlaylists: !standalone && mode === 'playlists' }
}

function PlaylistSelection({
	channelUrl,
	playlistText,
	selection,
	convert,
	disabled,
	onChange,
}: {
	channelUrl: string
	playlistText: string
	selection: ReturnType<typeof syncSelection>
	convert: boolean
	disabled: boolean
	onChange: (text: string) => void
}) {
	const [discovery, setDiscovery] = useState<{ url: string; playlists: YouTubePlaylist[] }>()
	const discover = useYouTubeAction()
	const choices = discovery?.url === channelUrl ? discovery.playlists : undefined

	async function discoverPlaylists() {
		const response = await discover.run((signal) =>
			requestYouTube<{ playlists: YouTubePlaylist[] }>('playlists', 'POST', signal, { url: channelUrl })
		)
		if (response) {
			setDiscovery({ url: channelUrl, playlists: response.playlists })
		}
	}

	function updateDiscoveredSelection(selected: string[]) {
		const discovered = new Set(choices?.map((playlist) => playlist.url))
		const retained = playlistEntries(playlistText).filter((entry) => {
			const url = canonicalPlaylistUrl(entry) ?? entry
			return !discovered.has(url) || selected.includes(url)
		})
		const retainedUrls = new Set(retained.map(canonicalPlaylistUrl))
		onChange([...retained, ...selected.filter((url) => !retainedUrls.has(url))].join('\n'))
	}

	return (
		<div className="space-y-2">
			<Textarea
				label="Playlist URLs"
				description={
					convert
						? 'Keep the original playlist in this list to preserve the existing folder and episodes.'
						: `One YouTube playlist URL per line, up to ${maxPlaylists}. Playlists share the channel folder.`
				}
				value={playlistText}
				onValueChange={onChange}
				minRows={2}
				maxRows={5}
				isInvalid={!!selection.error}
				errorMessage={selection.error}
				isDisabled={disabled}
			/>
			<Button
				size="sm"
				variant="flat"
				onPress={discoverPlaylists}
				isLoading={discover.pending}
				isDisabled={!selection.validUrl || disabled}
			>
				Load channel playlists
			</Button>
			<MediaError message={discover.error} />
			{choices &&
				(choices.length === 0 ? (
					<p className="text-tiny text-default-600">No playlists found for this channel.</p>
				) : (
					<CheckboxGroup
						label="Channel playlists"
						classNames={{ wrapper: 'max-h-40 min-w-0 overflow-y-auto' }}
						value={choices.map((playlist) => playlist.url).filter((url) => selection.urls.includes(url))}
						onValueChange={updateDiscoveredSelection}
						isDisabled={disabled}
						size="sm"
					>
						{choices.map((playlist) => (
							<Checkbox
								key={playlist.url}
								value={playlist.url}
								isDisabled={!selection.urls.includes(playlist.url) && selection.urls.length >= maxPlaylists}
							>
								{playlist.title || playlist.url}
							</Checkbox>
						))}
					</CheckboxGroup>
				))}
		</div>
	)
}

function YouTubeSyncFields({
	draft,
	selection,
	disabled,
	onChange,
}: {
	draft: SyncDraft
	selection: ReturnType<typeof syncSelection>
	disabled: boolean
	onChange: (changes: Partial<SyncDraft>) => void
}) {
	return (
		<>
			{draft.legacyPlaylist && (
				<Switch isSelected={draft.convert} onValueChange={(convert) => onChange({ convert })} isDisabled={disabled} size="sm">
					Use this playlist under a channel
				</Switch>
			)}
			<Input
				label="YouTube URL"
				placeholder={selection.standalone ? 'https://www.youtube.com/playlist?list=…' : 'https://www.youtube.com/@channel'}
				description={selection.standalone ? 'YouTube playlist URL.' : 'YouTube channel URL.'}
				type="url"
				value={selection.url}
				onValueChange={(url) => onChange(selection.standalone ? { standaloneUrl: url } : { channelUrl: url })}
				isInvalid={!!selection.url.trim() && !selection.validUrl}
				errorMessage={selection.standalone ? 'Enter a YouTube playlist URL.' : 'Enter a YouTube channel URL.'}
				isRequired={true}
				isDisabled={disabled}
			/>
			{!draft.legacyPlaylist && (
				<RadioGroup
					label="Sync mode"
					value={draft.mode}
					onValueChange={(value) => onChange({ mode: value === 'playlists' ? 'playlists' : 'all' })}
					isDisabled={disabled}
					orientation="horizontal"
					size="sm"
				>
					<Radio value="all">All channel videos</Radio>
					<Radio value="playlists">Selected playlists</Radio>
				</RadioGroup>
			)}
			{selection.usesPlaylists && (
				<PlaylistSelection
					channelUrl={selection.url.trim()}
					playlistText={draft.playlistText}
					selection={selection}
					convert={draft.convert}
					disabled={disabled}
					onChange={(playlistText) => onChange({ playlistText })}
				/>
			)}
		</>
	)
}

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
	const [draft, setDraft] = useState(() => initialSyncDraft(source))
	const selection = syncSelection(draft)
	const [label, setLabel] = useState(source?.label ?? '')
	const [limit, setLimit] = useState(String(source?.limit ?? 3))
	const [paused, setPaused] = useState(source?.paused ?? true)
	const savedInterval = source?.intervalSeconds ?? 0
	const [unit, setUnit] = useState(() => initialIntervalUnit(savedInterval))
	const [frequency, setFrequency] = useState(() => String(savedInterval / initialIntervalUnit(savedInterval).seconds))
	const save = useYouTubeAction()
	const validPlaylists = selection.urls.length > 0 && !selection.error
	const parsedLimit = Number(limit)
	const validLimit = Number.isInteger(parsedLimit) && parsedLimit >= 1 && parsedLimit <= 100
	const intervalSeconds = Number(frequency) * unit.seconds
	const validInterval =
		frequency !== '' && Number.isInteger(Number(frequency)) && intervalSeconds >= 0 && intervalSeconds <= maxIntervalSeconds
	const canSave = selection.validUrl && validLimit && validInterval && (!selection.usesPlaylists || validPlaylists)

	async function submit() {
		if (!canSave) {
			return
		}
		const input: YouTubeSourceInput = {
			url: selection.standalone ? (canonicalPlaylistUrl(selection.url) ?? selection.url.trim()) : selection.url.trim(),
			label: label.trim(),
			limit: parsedLimit,
			paused,
			intervalSeconds,
			...(selection.standalone ? {} : { syncMode: selection.mode, playlistUrls: selection.usesPlaylists ? selection.urls : [] }),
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
					className="min-h-0 w-full flex-1"
					validationBehavior="native"
					onSubmit={(event) => {
						event.preventDefault()
						submit()
					}}
				>
					<ModalBody className="min-h-0 w-full">
						<YouTubeSyncFields
							draft={draft}
							selection={selection}
							disabled={save.pending}
							onChange={(changes) => setDraft((current) => ({ ...current, ...changes }))}
						/>
						<Input label="Label" value={label} onValueChange={setLabel} isDisabled={save.pending} />
						<Input
							label="Video discovery limit"
							description={selection.usesPlaylists ? 'Maximum entries to check per playlist.' : undefined}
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
					<ModalFooter className="w-full shrink-0">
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
