import { MediaCredits } from '@/components/library/MediaCredits'

export function AboutPage() {
	return (
		<article aria-labelledby="about-title" className="qwb-page-gutter mx-auto w-full max-w-3xl space-y-5">
			<h1 id="about-title" className="qwb-page-title text-2xl font-semibold">
				About QWB
			</h1>
			<MediaCredits />
		</article>
	)
}
