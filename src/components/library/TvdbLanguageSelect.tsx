import { useLibraryMediaAction } from '@/api/libraryMedia'
import type { MediaTitle, TvdbLanguageChangeResult, TvdbLanguageSettings } from '@/types/library-media'
import { Alert, Select, SelectItem } from '@heroui/react'
import { useEffect, useId, useState } from 'react'
import { RefreshProgress } from './RefreshStatus.tsx'

export function useTvdbLanguageSettings(title: MediaTitle, canMatch: boolean, onRefreshed: () => void) {
	const path = title.kind === 'show' && title.metadata && canMatch ? `titles/${encodeURIComponent(title.key)}/tvdb-language` : null
	const settings = useLibraryMediaAction<TvdbLanguageSettings>()
	const save = useLibraryMediaAction<TvdbLanguageChangeResult>()
	const [saved, setSaved] = useState<Pick<TvdbLanguageChangeResult, 'language' | 'refreshError'>>()
	const [pendingLanguage, setPendingLanguage] = useState<string>()
	const load = settings.run
	const languages = settings.data?.languages
	const language = saved ? saved.language : settings.data?.language
	const error = settings.error ?? save.error

	useEffect(() => {
		if (path) {
			load(path)
		}
	}, [load, path])

	async function select(value: string) {
		if (!path || save.pending || value === (language ?? '')) {
			return
		}
		setPendingLanguage(value)
		const result = await save.run(path, 'PUT', { language: value || null, refresh: true })
		if (result) {
			setSaved({
				language: result.language,
				refreshError: result.refreshed === false ? (result.refreshError ?? 'TVDB could not refresh this show.') : undefined,
			})
			if (result.refreshed) {
				onRefreshed()
			}
		}
	}

	return path
		? {
				language: save.pending ? pendingLanguage : language,
				languages,
				error,
				loading: settings.pending,
				saving: save.pending,
				refreshError: saved?.refreshError,
				clearRefreshError: () => setSaved((current) => (current?.refreshError ? { language: current.language } : current)),
				select,
			}
		: undefined
}

type TvdbLanguageState = NonNullable<ReturnType<typeof useTvdbLanguageSettings>>

export function TvdbLanguageSelect({
	language,
	languages,
	loading,
	saving,
	select,
	disabled,
}: Pick<TvdbLanguageState, 'language' | 'languages' | 'loading' | 'saving' | 'select'> & { disabled: boolean }) {
	const helpId = useId()
	const options = [{ id: 'original', name: 'Original language' }, ...(languages ?? [])]
	const isDisabled = !languages || saving || disabled
	return (
		<div className="min-w-0">
			<Select
				label="TVDB language"
				aria-label="TVDB metadata language"
				aria-describedby={helpId}
				aria-busy={loading || saving}
				aria-disabled={isDisabled}
				labelPlacement="outside-left"
				size="sm"
				variant="bordered"
				className="w-72 min-w-0 max-w-full"
				classNames={{
					label: 'shrink-0 text-small text-default-600',
					value: 'text-small',
					trigger: 'qwb-tvdb-language-trigger max-sm:min-h-11',
				}}
				selectedKeys={[language || 'original']}
				disallowEmptySelection={true}
				isDisabled={isDisabled}
				isLoading={loading}
				items={options}
				onChange={({ target }) => {
					if (target.value) {
						select(target.value === 'original' ? '' : target.value)
					}
				}}
			>
				{({ id, name }) => <SelectItem key={id}>{name}</SelectItem>}
			</Select>
			<span className="sr-only" id={helpId}>
				Changing the language refreshes this TV show’s metadata.
			</span>
		</div>
	)
}

export function TvdbLanguageFeedback({ saving, error, refreshError }: Pick<TvdbLanguageState, 'saving' | 'error' | 'refreshError'>) {
	if (saving) {
		return <RefreshProgress label="Refreshing TVDB metadata" />
	}
	if (error || refreshError) {
		return (
			<Alert
				color="danger"
				variant="flat"
				hideIcon={true}
				className="basis-full"
				classNames={{ description: 'text-tiny' }}
				description={error ?? `Language saved. ${refreshError} Use Refresh metadata to try again.`}
			/>
		)
	}
	return null
}
