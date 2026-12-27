import { MediaCredits } from '@/components/library/MediaCredits'

export function AboutPage() {
	return (
		<article aria-labelledby="about-title" className="mx-auto w-full max-w-3xl space-y-5 px-4 py-6 sm:px-6 sm:py-8">
			<h1 id="about-title" className="qwb-page-title text-2xl font-semibold">
				About QWB
			</h1>
			<MediaCredits />
		</article>
	)
}
