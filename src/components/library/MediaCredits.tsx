import { Link } from '@heroui/react'
import { useState } from 'react'

const tmdbLogo =
	'https://www.themoviedb.org/assets/v4/logos/v2/blue_short-8e7b30f73a4020692ccca9c88bafe5dcb6f8a62a4c6bc55cd9ba82bb2cd95f6c.svg'

export function MediaCredits() {
	const [logoUnavailable, setLogoUnavailable] = useState(false)
	return (
		<section aria-labelledby="metadata-credits" className="qwb-content-card space-y-4 p-4 sm:p-5">
			<h2 id="metadata-credits" className="text-medium font-semibold">
				Metadata credits
			</h2>
			<div className="space-y-2">
				<Link
					className="inline-flex items-center gap-2 text-foreground"
					underline="hover"
					href="https://www.themoviedb.org"
					isExternal={true}
					showAnchorIcon={true}
				>
					The Movie Database
					{!logoUnavailable && (
						<img
							alt=""
							src={tmdbLogo}
							width={56}
							className="h-auto"
							referrerPolicy="no-referrer"
							onError={() => setLogoUnavailable(true)}
						/>
					)}
				</Link>
				<p className="text-small text-default-600">This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
			</div>
			<Link underline="hover" href="https://www.thetvdb.com" isExternal={true} showAnchorIcon={true} className="text-foreground">
				TV metadata from TheTVDB
			</Link>
			<p>
				<Link
					underline="hover"
					href="https://www.justwatch.com"
					isExternal={true}
					showAnchorIcon={true}
					className="text-foreground"
				>
					Streaming and rental availability from JustWatch
				</Link>
			</p>
		</section>
	)
}
