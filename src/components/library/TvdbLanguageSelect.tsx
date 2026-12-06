import { useLibraryMediaAction } from '@/api/libraryMedia'
import type { TvdbLanguageSettings } from '@/types/library-media'
import { useEffect, useState } from 'react'

export function TvdbLanguageSelect() {
	const settings = useLibraryMediaAction<TvdbLanguageSettings>()
	const save = useLibraryMediaAction<Pick<TvdbLanguageSettings, 'language'>>()
	const [saved, setSaved] = useState<Pick<TvdbLanguageSettings, 'language'>>()
	const load = settings.run
	const languages = settings.data?.languages
	const language = saved ? saved.language : settings.data?.language
	const error = settings.error ?? save.error

	useEffect(() => {
		load('tvdb/languages')
	}, [load])

	async function select(value: string) {
		const result = await save.run('tvdb/language', 'PUT', { language: value || null })
		if (result) {
			setSaved(result)
		}
	}

	return (
		<div className="flex min-w-0 flex-col gap-1 px-3 pt-2.5">
			<label className="flex flex-col gap-1 text-small font-medium">
				TVDB metadata language
				<select
					className="min-w-0 rounded-small border border-divider bg-content1 px-2 py-1.5 text-small font-normal text-foreground"
					value={language ?? ''}
					disabled={!languages || save.pending}
					aria-busy={settings.pending || save.pending}
					onChange={(event) => select(event.target.value)}
				>
					<option value="">Original language</option>
					{languages?.map(({ id, name }) => (
						<option key={id} value={id}>
							{name}
						</option>
					))}
				</select>
			</label>
			{error ? (
				<p role="alert" className="text-tiny text-danger">
					{error}
				</p>
			) : (
				<p className="text-tiny text-default-600">Applies on the next metadata refresh.</p>
			)}
		</div>
	)
}
