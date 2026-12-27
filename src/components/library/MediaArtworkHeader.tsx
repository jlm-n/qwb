import { useShellArtwork } from '@/components/layout/ContextualHeader'
import { getPosterHue } from '@/lib/posterPalette'
import { type CSSProperties, type ReactNode, useEffect, useState } from 'react'

export function MediaArtworkHeader({
	poster,
	className,
	children,
	as: Element = 'header',
	themePage = false,
}: { poster?: string | null; className: string; children: ReactNode; as?: 'header' | 'div'; themePage?: boolean }) {
	const [palette, setPalette] = useState<{ poster: string; hue: number }>()
	const [failedPoster, setFailedPoster] = useState<string>()

	useEffect(() => {
		if (!poster) {
			return
		}
		let current = true
		getPosterHue(poster).then((hue) => {
			if (current) {
				setPalette(hue === null ? undefined : { poster, hue })
			}
		})
		return () => {
			current = false
		}
	}, [poster])

	const artwork = palette?.poster === poster ? palette : undefined
	const canShowBackdrop = poster && poster !== failedPoster
	useShellArtwork(themePage ? artwork?.hue : undefined)
	return (
		<Element
			className={`qwb-media-header ${className}`}
			data-media-artwork={artwork ? '' : undefined}
			style={
				artwork
					? ({ '--qwb-media-hue': artwork.hue } as CSSProperties)
					: ({ '--qwb-media-wash': 'hsl(var(--heroui-content1))' } as CSSProperties)
			}
		>
			{canShowBackdrop && (
				<div className="qwb-media-backdrop" aria-hidden={true}>
					<img
						key={poster}
						src={poster}
						alt=""
						decoding="async"
						referrerPolicy="no-referrer"
						onError={() => setFailedPoster(poster)}
					/>
				</div>
			)}
			{children}
		</Element>
	)
}
