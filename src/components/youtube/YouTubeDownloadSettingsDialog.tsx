import { MediaError } from '@/components/library/mediaStatus'
import {
	Button,
	Form,
	Input,
	Modal,
	ModalBody,
	ModalContent,
	ModalFooter,
	ModalHeader,
	Select,
	SelectItem,
	Spinner,
	Switch,
} from '@heroui/react'
import { IconSettings } from '@tabler/icons-react'
import { useEffect, useState } from 'react'
import {
	type YouTubeDownloadSettings,
	type YouTubeDownloadSettingsResponse,
	type YouTubeSource,
	requestYouTube,
	useYouTubeAction,
	youTubeSourceName,
} from './api.ts'

const resolutions = [
	{ value: 0, label: 'Best available' },
	{ value: 2160, label: '2160p (4K)' },
	{ value: 1440, label: '1440p' },
	{ value: 1080, label: '1080p' },
	{ value: 720, label: '720p' },
	{ value: 480, label: '480p' },
] as const

const containers = [
	{ value: 'auto', label: 'Automatic' },
	{ value: 'mp4', label: 'MP4' },
	{ value: 'mkv', label: 'MKV' },
] as const

const subtitleModes = [
	{ value: 'off', label: 'Off' },
	{ value: 'manual', label: 'Uploaded subtitles' },
	{ value: 'auto', label: 'Uploaded and automatic subtitles' },
] as const

const subtitleLanguage = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,6}$/

function parseSubtitleLanguages(input: string) {
	const languages = input
		.split(',')
		.map((code) => code.trim())
		.filter(Boolean)
	const unique = new Set(languages.map((code) => code.toLowerCase()))
	return languages.length <= 12 &&
		unique.size === languages.length &&
		languages.every((code) => subtitleLanguage.test(code) && code.toLowerCase() !== 'all')
		? languages
		: undefined
}

function ProfileSelect<Value extends string | number>({
	label,
	value,
	options,
	disabled,
	onChange,
}: {
	label: string
	value: Value
	options: readonly { value: Value; label: string }[]
	disabled: boolean
	onChange: (value: Value) => void
}) {
	return (
		<Select
			label={label}
			selectedKeys={[String(value)]}
			disallowEmptySelection={true}
			isDisabled={disabled}
			onChange={(event) => {
				const option = options.find(({ value }) => String(value) === event.target.value)
				if (option) {
					onChange(option.value)
				}
			}}
		>
			{options.map(({ value, label }) => (
				<SelectItem key={String(value)}>{label}</SelectItem>
			))}
		</Select>
	)
}

function DownloadProfileFields({
	settings,
	languageText,
	invalidLanguages,
	disabled,
	onChange,
	onChangeLanguages,
}: {
	settings: YouTubeDownloadSettings
	languageText: string
	invalidLanguages: boolean
	disabled: boolean
	onChange: (changes: Partial<YouTubeDownloadSettings>) => void
	onChangeLanguages: (value: string) => void
}) {
	return (
		<>
			<div className="grid gap-3 sm:grid-cols-2">
				<ProfileSelect
					label="Maximum resolution"
					value={settings.maxHeight}
					options={resolutions}
					disabled={disabled}
					onChange={(maxHeight) => onChange({ maxHeight })}
				/>
				<ProfileSelect
					label="Container"
					value={settings.container}
					options={containers}
					disabled={disabled}
					onChange={(container) => onChange({ container })}
				/>
			</div>
			<ProfileSelect
				label="Subtitles"
				value={settings.subtitles}
				options={subtitleModes}
				disabled={disabled}
				onChange={(subtitles) => onChange({ subtitles })}
			/>
			<Input
				label="Subtitle languages"
				placeholder="en, fr"
				description="Separate language codes with commas. Leave blank for yt-dlp’s default."
				value={languageText}
				onValueChange={onChangeLanguages}
				isDisabled={disabled || settings.subtitles === 'off'}
				isInvalid={invalidLanguages}
				errorMessage="Enter up to 12 distinct language codes, such as en, fr or pt-BR."
			/>
			<div className="grid gap-3 sm:grid-cols-2">
				<Switch
					size="sm"
					isSelected={settings.embedMetadata}
					isDisabled={disabled}
					onValueChange={(embedMetadata) => onChange({ embedMetadata })}
				>
					Embed metadata and chapters
				</Switch>
				<Switch
					size="sm"
					isSelected={settings.embedThumbnail}
					isDisabled={disabled}
					onValueChange={(embedThumbnail) => onChange({ embedThumbnail })}
				>
					Embed thumbnail
				</Switch>
			</div>
			{settings.container === 'auto' && <p className="text-tiny text-default-600">Automatic container selection uses MKV.</p>}
		</>
	)
}

function useDownloadSettings(path: string) {
	const [profile, setProfile] = useState<YouTubeDownloadSettingsResponse>()
	const [error, setError] = useState<string>()
	const [attempt, setAttempt] = useState(0)
	// biome-ignore lint/correctness/useExhaustiveDependencies: Retrying uses the same profile URL.
	useEffect(() => {
		const controller = new AbortController()
		setError(undefined)
		requestYouTube<YouTubeDownloadSettingsResponse>(path, 'GET', controller.signal).then(
			(result) => {
				if (!controller.signal.aborted) {
					setProfile(result)
				}
			},
			(error: Error) => {
				if (!controller.signal.aborted) {
					setError(error.message)
				}
			}
		)
		return () => controller.abort()
	}, [path, attempt])
	return { profile, error, retry: () => setAttempt((value) => value + 1) }
}

function DownloadSettingsForm({
	profile,
	source,
	pending,
	error,
	onClose,
	onSave,
}: {
	profile: YouTubeDownloadSettingsResponse
	source?: YouTubeSource
	pending: boolean
	error?: string
	onClose: () => void
	onSave: (settings: YouTubeDownloadSettings | null) => Promise<void>
}) {
	const [settings, setSettings] = useState(profile.settings)
	const [inherited, setInherited] = useState(Boolean(source && profile.inherited))
	const [languageText, setLanguageText] = useState(profile.settings.subtitleLanguages.join(', '))
	const languages = parseSubtitleLanguages(languageText)
	const invalidLanguages = !inherited && settings.subtitles !== 'off' && languages === undefined
	const showFields = !inherited || profile.inherited

	return (
		<Form
			className="w-full"
			onSubmit={(event) => {
				event.preventDefault()
				if (!invalidLanguages) {
					onSave(inherited ? null : { ...settings, subtitleLanguages: languages ?? [] })
				}
			}}
		>
			<ModalBody className="w-full">
				{source && (
					<>
						<p className="text-small text-default-600 [overflow-wrap:anywhere]">{youTubeSourceName(source)}</p>
						<Switch isSelected={inherited} onValueChange={setInherited} isDisabled={pending} size="sm">
							Use global settings
						</Switch>
					</>
				)}
				{!source && <p className="text-small text-default-600">Defaults for manual and automatic YouTube downloads.</p>}
				{showFields ? (
					<DownloadProfileFields
						settings={inherited ? profile.settings : settings}
						languageText={inherited ? profile.settings.subtitleLanguages.join(', ') : languageText}
						invalidLanguages={invalidLanguages}
						disabled={pending || inherited}
						onChange={(changes) => setSettings((value) => ({ ...value, ...changes }))}
						onChangeLanguages={setLanguageText}
					/>
				) : (
					<p className="text-small text-default-600">This source will use the global download settings after saving.</p>
				)}
				<MediaError message={error} />
			</ModalBody>
			<ModalFooter className="w-full">
				<Button variant="flat" onPress={onClose} isDisabled={pending}>
					Cancel
				</Button>
				<Button type="submit" color="primary" isDisabled={invalidLanguages} isLoading={pending}>
					Save settings
				</Button>
			</ModalFooter>
		</Form>
	)
}

export function YouTubeDownloadSettingsDialog({ source, onClose }: { source?: YouTubeSource; onClose: () => void }) {
	const path = source ? `sources/${source.id}/download-settings` : 'download-settings'
	const { profile, error, retry } = useDownloadSettings(path)
	const save = useYouTubeAction()

	async function saveProfile(settings: YouTubeDownloadSettings | null) {
		const result = await save.run((signal) => requestYouTube<YouTubeDownloadSettingsResponse>(path, 'PUT', signal, { settings }))
		if (result) {
			onClose()
		}
	}

	return (
		<Modal
			isOpen={true}
			onClose={onClose}
			size="lg"
			scrollBehavior="inside"
			isDismissable={!save.pending}
			hideCloseButton={save.pending}
			isKeyboardDismissDisabled={save.pending}
			classNames={{ base: 'qwb-sheet', header: 'qwb-sheet-header' }}
		>
			<ModalContent>
				<ModalHeader>{source ? 'YouTube source download settings' : 'Global YouTube download settings'}</ModalHeader>
				{profile ? (
					<DownloadSettingsForm
						profile={profile}
						source={source}
						pending={save.pending}
						error={save.error}
						onClose={onClose}
						onSave={saveProfile}
					/>
				) : (
					<ModalBody className="pb-5">
						<MediaError message={error} />
						{error ? (
							<Button onPress={retry} variant="flat" className="self-start">
								Retry
							</Button>
						) : (
							<Spinner label="Loading download settings" size="sm" />
						)}
					</ModalBody>
				)}
			</ModalContent>
		</Modal>
	)
}

export function YouTubeDownloadSettingsButton() {
	const [open, setOpen] = useState(false)
	return (
		<>
			<Button
				size="sm"
				variant="flat"
				className="qwb-glass-control max-sm:min-h-11"
				startContent={<IconSettings aria-hidden={true} size={16} />}
				onPress={() => setOpen(true)}
			>
				Download settings
			</Button>
			{open && <YouTubeDownloadSettingsDialog onClose={() => setOpen(false)} />}
		</>
	)
}
