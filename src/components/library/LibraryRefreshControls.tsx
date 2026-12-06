import type { LibraryRefreshSource, LibraryRefreshStatus, LibraryStatus } from '@/types/library-inventory'
import { Button, Popover, PopoverContent, PopoverTrigger } from '@heroui/react'
import { IconChevronDown, IconRefresh } from '@tabler/icons-react'
import { RefreshStatus } from './RefreshStatus.tsx'
import { TvdbLanguageSelect } from './TvdbLanguageSelect.tsx'
import { libraryRefreshSources } from './useLibraryConnection.ts'

const sourceLabels: Record<LibraryRefreshSource, string> = {
	filesystem: 'Refresh filesystem',
	movies: 'Refresh movie files',
	tvshows: 'Refresh TV show files',
	torrents: 'Refresh torrent state',
	metadata: 'Refresh metadata',
}

function RefreshControl({
	source,
	state,
	pending,
	actionError,
	disabled,
	refresh,
}: {
	source: LibraryRefreshSource
	state: LibraryRefreshStatus
	pending: boolean
	actionError?: string
	disabled: boolean
	refresh: () => void
}) {
	const loading = pending || state.running
	const error = actionError ?? state.error
	return (
		<div className="flex min-w-0 flex-col items-start gap-1 px-3 py-2.5">
			<Button
				aria-label={sourceLabels[source]}
				aria-busy={loading}
				aria-disabled={disabled || loading}
				size="sm"
				variant="flat"
				isDisabled={disabled}
				startContent={
					<IconRefresh size={16} aria-hidden={true} className={loading ? 'animate-spin motion-reduce:animate-none' : undefined} />
				}
				onPress={() => {
					if (!loading) {
						refresh()
					}
				}}
			>
				{sourceLabels[source]}
			</Button>
			<RefreshStatus state={state} label={sourceLabels[source]} loading={loading} />
			{error && (
				<p className="text-tiny text-danger" role="alert">
					{error}
				</p>
			)}
			{disabled && <p className="text-tiny text-default-600">Configure TMDB or TVDB to refresh metadata.</p>}
		</div>
	)
}

export function LibraryRefreshControls({
	status,
	actions,
	onRefresh,
}: {
	status: LibraryStatus
	actions: Partial<Record<LibraryRefreshSource, { pending: boolean; error?: string }>>
	onRefresh: (source: LibraryRefreshSource) => void
}) {
	const refreshes = status.refreshes
	if (!refreshes) {
		return null
	}
	return (
		<Popover placement="bottom-end" offset={6}>
			<PopoverTrigger>
				<Button
					aria-label="Library refresh"
					className="min-w-0 shrink-0 gap-1.5 px-2.5 sm:px-3"
					variant="bordered"
					startContent={<IconRefresh className="size-4 shrink-0" aria-hidden={true} />}
					endContent={<IconChevronDown className="size-3.5 shrink-0 text-default-600" aria-hidden={true} />}
				>
					Refresh
				</Button>
			</PopoverTrigger>
			<PopoverContent aria-label="Library refresh" className="max-w-[calc(100vw-1.5rem)] p-0">
				<section
					aria-label="Library refresh actions"
					className="w-72 max-w-full max-h-[calc(100dvh-4rem)] divide-y divide-divider overflow-y-auto"
				>
					{libraryRefreshSources.map((source) => {
						const state = refreshes[source]
						if (!state || (source === 'filesystem' && refreshes.movies && refreshes.tvshows)) {
							return null
						}
						return (
							<div key={source}>
								{source === 'metadata' && status.providers?.tvdb && <TvdbLanguageSelect />}
								<RefreshControl
									source={source}
									state={state}
									pending={actions[source]?.pending ?? false}
									actionError={actions[source]?.error}
									disabled={source === 'metadata' && !(status.providers?.tmdb || status.providers?.tvdb)}
									refresh={() => onRefresh(source)}
								/>
							</div>
						)
					})}
				</section>
			</PopoverContent>
		</Popover>
	)
}
