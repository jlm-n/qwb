import type { MediaInfoTags } from '@/types/media-info'
import { Chip } from '@heroui/react'
import { IconHeadphones, IconSubtitles } from '@tabler/icons-react'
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

export function TrackLanguages({ codes, kind }: { codes: string[]; kind: 'audio' | 'subtitles' }) {
	if (codes.length === 0) {
		return null
	}
	const label = kind === 'audio' ? 'Audio languages' : 'Subtitle languages'
	const Icon = kind === 'audio' ? IconHeadphones : IconSubtitles
	return (
		<div className="flex items-start gap-1">
			<Icon size={16} aria-hidden="true" className="mt-1 shrink-0 text-default-600" />
			<ul aria-label={label} className="flex flex-wrap gap-1">
				{codes.map((code) => {
					const { region, label, name } = languageDisplay(code)
					return (
						<li key={code}>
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
				})}
			</ul>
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
