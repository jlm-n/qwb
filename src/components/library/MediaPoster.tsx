import type { MediaKind } from '@/types/library-media'
import { IconDeviceTv, IconMovie } from '@tabler/icons-react'
import { useState } from 'react'

export function MediaPoster({
	kind,
	url,
	alt = '',
	size = 'small',
	className,
}: { kind: MediaKind; url?: string | null; alt?: string; size?: 'small' | 'large'; className?: string }) {
	const [failedUrl, setFailedUrl] = useState<string>()
	const Placeholder = kind === 'movie' ? IconMovie : IconDeviceTv
	const large = size === 'large'

	return (
		<span
			aria-hidden={alt ? undefined : true}
			data-media-poster=""
			className={`grid shrink-0 place-items-center overflow-hidden bg-default-100 text-default-400 ${
				large ? 'aspect-[2/3] w-20 rounded-medium ring-1 ring-divider sm:w-28 lg:w-32' : 'h-[60px] w-10 rounded-small'
			}${className ? ` ${className}` : ''}`}
		>
			{url && url !== failedUrl ? (
				<img
					key={url}
					src={url}
					alt={alt}
					width={large ? 128 : 40}
					height={large ? 192 : 60}
					loading={large ? 'eager' : 'lazy'}
					decoding="async"
					referrerPolicy="no-referrer"
					className="size-full object-cover"
					onError={() => setFailedUrl(url)}
				/>
			) : (
				<Placeholder size={large ? 30 : 18} stroke={1.5} aria-hidden="true" data-poster-placeholder="" />
			)}
		</span>
	)
}
