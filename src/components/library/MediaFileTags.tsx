import type { MediaInfoTags } from '@/types/media-info'
import { Button, Chip } from '@heroui/react'
import { IconChevronDown, IconFlag, IconHeadphones, IconSubtitles } from '@tabler/icons-react'
import { useId, useState } from 'react'
import CountryFlag from 'react-emoji-flag'
import { ReleaseTagChip } from './ReleaseTagChip.tsx'

const languageNames = new Intl.DisplayNames(undefined, { type: 'language' })
const countryCode = /^[A-Z]{2}$/

function languageDisplay(code: string) {
	const label = code.toUpperCase()
	try {
		const locale = new Intl.Locale(code)
		const name = languageNames.of(locale.baseName) ?? label
		const region = locale.language && locale.language !== 'und' ? locale.maximize().region : undefined
		return { label, name, region: region && countryCode.test(region) ? region : undefined }
	} catch {
		return { label, name: label }
	}
}

function LanguageChip({ code }: { code: string }) {
	const { region, label, name } = languageDisplay(code)
	return (
		<li>
			<Chip
				size="sm"
				variant="flat"
				title={name}
				className="h-6 whitespace-nowrap"
				classNames={{ content: 'flex items-center gap-1' }}
			>
				{region && (
					<span aria-hidden="true">
						<CountryFlag countryCode={region} title={name} />
					</span>
				)}
				{label}
			</Chip>
		</li>
	)
}

function TrackLanguages({ codes, kind }: { codes: string[]; kind: 'audio' | 'subtitles' }) {
	if (codes.length === 0) {
		return null
	}
	const label = kind === 'audio' ? 'Audio languages' : 'Subtitle languages'
	const Icon = kind === 'audio' ? IconHeadphones : IconSubtitles
	return (
		<div className="flex items-start gap-1">
			<Icon size={16} aria-hidden="true" className="mt-1 shrink-0 text-default-600" />
			<ul aria-label={label} className="flex flex-wrap gap-1">
				{codes.map((code) => (
					<LanguageChip key={code} code={code} />
				))}
			</ul>
		</div>
	)
}

function canonicalSubtitleCode(code: string) {
	const normalized = code.trim().replace(/_/g, '-').toLowerCase()
	try {
		return new Intl.Locale(normalized).baseName
	} catch {
		return normalized
	}
}

function splitSubtitleLanguages(codes: string[]) {
	const other = new Set(codes.map(canonicalSubtitleCode).filter(Boolean))
	const preferred: string[] = []
	for (const language of ['fr', 'en']) {
		const code = other.has(language) ? language : [...other].find((entry) => entry.startsWith(`${language}-`))
		if (code) {
			preferred.push(code)
			other.delete(code)
		}
	}
	return { preferred, other: [...other] }
}

export function ReleaseSubtitleLanguages({ codes }: { codes: string[] }) {
	const [expanded, setExpanded] = useState(false)
	const otherId = useId()
	const { preferred, other } = splitSubtitleLanguages(codes)
	const otherCount = other.length.toLocaleString()
	if (preferred.length === 0 && other.length === 0) {
		return null
	}
	return (
		<div className="flex min-w-0 max-w-full items-start gap-1">
			<IconSubtitles size={16} aria-hidden="true" className="mt-1 shrink-0 text-default-600" />
			<div className="min-w-0">
				<ul aria-label="Subtitle languages" className="flex flex-wrap items-center gap-1">
					{preferred.map((code) => (
						<LanguageChip key={code} code={code} />
					))}
					{other.length > 0 && (
						<li>
							<Button
								aria-controls={otherId}
								aria-expanded={expanded}
								aria-label={`${expanded ? 'Hide' : 'Show'} ${otherCount} more subtitle ${other.length === 1 ? 'language' : 'languages'}`}
								size="sm"
								variant="flat"
								radius="full"
								className="h-6 min-w-0 gap-1 px-2 text-tiny tabular-nums max-md:min-h-9"
								startContent={<IconFlag size={14} aria-hidden="true" />}
								endContent={
									<IconChevronDown size={12} aria-hidden="true" className={expanded ? 'rotate-180' : undefined} />
								}
								onPress={() => setExpanded((open) => !open)}
							>
								+{otherCount}
							</Button>
						</li>
					)}
				</ul>
				{other.length > 0 && (
					<div id={otherId} hidden={!expanded}>
						{expanded && (
							<ul aria-label="Other subtitle languages" className="mt-1 flex flex-wrap gap-1">
								{other.map((code) => (
									<LanguageChip key={code} code={code} />
								))}
							</ul>
						)}
					</div>
				)}
			</div>
		</div>
	)
}

export function MediaFileTags({ tags }: { tags?: MediaInfoTags }) {
	if (!tags) {
		return null
	}
	const { audio, hdr, subtitles, videoCodecs } = tags
	const hasVideo = videoCodecs.length > 0 || hdr.length > 0
	if (!hasVideo && audio.length === 0 && subtitles.length === 0) {
		return null
	}
	return (
		<div className="mt-1 flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1">
			{hasVideo && (
				<ul aria-label="Video formats" className="flex flex-wrap items-center gap-1">
					{videoCodecs.map((label) => (
						<li key={label}>
							<ReleaseTagChip tag={{ filter: 'codec', key: label.toLowerCase(), label }} selected={false} />
						</li>
					))}
					{hdr.map((label) => (
						<li key={label}>
							<ReleaseTagChip
								tag={{ filter: 'format', key: label.startsWith('DV') ? 'dolby-vision' : 'hdr', label }}
								selected={false}
							/>
						</li>
					))}
				</ul>
			)}
			<TrackLanguages codes={audio} kind="audio" />
			<TrackLanguages codes={subtitles} kind="subtitles" />
		</div>
	)
}
