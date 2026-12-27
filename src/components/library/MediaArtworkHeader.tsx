import { getPosterHue } from '@/lib/posterPalette'
import { type CSSProperties, type ReactNode, useEffect, useState } from 'react'

export function MediaArtworkHeader({ poster, className, children }: { poster?: string | null; className: string; children: ReactNode }) {
	const [palette, setPalette] = useState<{ poster: string; hue: number }>()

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
	return (
		<header
			className={`qwb-media-header ${className}`}
			data-media-artwork={artwork ? '' : undefined}
			style={artwork ? ({ '--qwb-media-hue': artwork.hue } as CSSProperties) : undefined}
		>
			{artwork && (
				<div className="qwb-media-backdrop" aria-hidden={true}>
					<img src={artwork.poster} alt="" decoding="async" referrerPolicy="no-referrer" />
				</div>
			)}
			{children}
		</header>
	)
}
