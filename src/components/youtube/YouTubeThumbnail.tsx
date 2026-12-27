import { IconPlaylist, IconUserCircle, IconVideo } from '@tabler/icons-react'
import { useState } from 'react'

const thumbnails = {
	channel: { className: 'size-9 rounded-full sm:size-10', width: 40, height: 40, placeholder: IconUserCircle },
	playlist: { className: 'aspect-video w-14 rounded-small sm:w-16', width: 64, height: 36, placeholder: IconPlaylist },
	video: { className: 'aspect-video w-16 rounded-small sm:w-24', width: 96, height: 54, placeholder: IconVideo },
}

const largeThumbnails = {
	channel: { className: 'size-[4.5rem] rounded-full ring-1 ring-divider sm:size-28', width: 112, height: 112 },
	playlist: { className: 'aspect-video w-20 rounded-medium ring-1 ring-divider sm:w-32', width: 128, height: 72 },
	video: { className: 'aspect-video w-20 rounded-medium ring-1 ring-divider sm:w-32', width: 128, height: 72 },
}

function httpsThumbnail(value?: string) {
	if (value) {
		try {
			const url = new URL(value)
			if (url.protocol === 'https:' && !url.username && !url.password) {
				return url.href
			}
		} catch {
			return undefined
		}
	}
}

export function YouTubeThumbnail({ url, kind, size = 'small' }: { url?: string; kind: keyof typeof thumbnails; size?: 'small' | 'large' }) {
	const [failedUrl, setFailedUrl] = useState<string>()
	const src = httpsThumbnail(url)
	const { placeholder: Placeholder } = thumbnails[kind]
	const { className, width, height } = size === 'large' ? largeThumbnails[kind] : thumbnails[kind]

	return (
		<span
			aria-hidden={true}
			className={`grid shrink-0 place-items-center overflow-hidden bg-default-100 text-default-400 ${className}`}
		>
			{src && src !== failedUrl ? (
				<img
					key={src}
					src={src}
					alt=""
					width={width}
					height={height}
					loading="lazy"
					decoding="async"
					referrerPolicy="no-referrer"
					className="size-full object-cover"
					onError={() => setFailedUrl(src)}
				/>
			) : (
				<Placeholder aria-hidden={true} size={size === 'large' ? 32 : 19} stroke={1.5} />
			)}
		</span>
	)
}
