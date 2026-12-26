import type { MediaKind } from '@/types/library-media'
import { IconDeviceTv, IconMovie } from '@tabler/icons-react'
import { useState } from 'react'

const posterSizes = {
	small: { width: 40, height: 60, icon: 18, loading: 'lazy', className: 'h-[60px] w-10 rounded-small' },
	large: {
		width: 128,
		height: 192,
		icon: 30,
		loading: 'eager',
		className: 'aspect-[2/3] w-20 rounded-medium ring-1 ring-divider sm:w-28 lg:w-32',
	},
	tile: { width: 185, height: 278, icon: 30, loading: 'lazy', className: 'aspect-[2/3] w-full' },
} as const

export function MediaPoster({
	kind,
	url,
	alt = '',
	size = 'small',
	className,
}: { kind: MediaKind; url?: string | null; alt?: string; size?: keyof typeof posterSizes; className?: string }) {
	const [failedUrl, setFailedUrl] = useState<string>()
	const Placeholder = kind === 'movie' ? IconMovie : IconDeviceTv
	const dimensions = posterSizes[size]

	return (
		<span
			aria-hidden={alt ? undefined : true}
			data-media-poster=""
			className={`grid shrink-0 place-items-center overflow-hidden bg-default-100 text-default-400 ${dimensions.className} ${className ?? ''}`}
		>
			{url && url !== failedUrl ? (
				<img
					key={url}
					src={url}
					alt={alt}
					width={dimensions.width}
					height={dimensions.height}
					loading={dimensions.loading}
					decoding="async"
					referrerPolicy="no-referrer"
					className="size-full object-cover"
					onError={() => setFailedUrl(url)}
				/>
			) : (
				<Placeholder size={dimensions.icon} stroke={1.5} aria-hidden="true" data-poster-placeholder="" />
			)}
		</span>
	)
}
