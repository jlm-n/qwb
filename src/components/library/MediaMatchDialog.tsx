import { mediaErrorMessage, requestLibraryMedia } from '@/api/libraryMedia'
import type { MediaMatchSave } from '@/api/useMediaMatch'
import { compileSearchPattern } from '@/lib/search'
import type { MediaCandidate, MediaTitle } from '@/types/library-media'
import { Button, Form, Input, Link, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Spinner } from '@heroui/react'
import { useEffect, useRef, useState } from 'react'
import { MediaPoster } from './MediaPoster.tsx'
import { MediaError, movieMatchReviewReason } from './mediaStatus.tsx'

export function MediaMatchSaveNotice({ saveState }: { saveState?: MediaMatchSave }) {
	if (!saveState) {
		return null
	}
	if (saveState.error) {
		return <MediaError message={`${saveState.title.title} — ${saveState.error}`} />
	}
	return <output className="text-small text-default-600">Saving the match for {saveState.title.title}…</output>
}

export function MediaMatchDialog({
	title,
	onClose,
	onSave,
	saveState,
}: { title: MediaTitle; onClose: () => void; onSave: (id: number) => void; saveState?: MediaMatchSave }) {
	const [search, setSearch] = useState(title.title)
	const [requested, setRequested] = useState({ query: '' })
	const [candidates, setCandidates] = useState<MediaCandidate[]>()
	const [searchError, setSearchError] = useState<string>()
	const dismissButton = useRef<HTMLButtonElement>(null)
	const path = `titles/${encodeURIComponent(title.key)}`
	const provider = title.kind === 'movie' ? 'TMDB' : 'TVDB'
	const reviewReason = movieMatchReviewReason(title)
	const searching = candidates === undefined && searchError === undefined
	const saving = saveState?.candidateId !== undefined
	const regex = compileSearchPattern(search)
	const visible = regex ? candidates?.filter((candidate) => [candidate.title, ...candidate.aliases].some(regex.matches)) : candidates

	useEffect(() => {
		const controller = new AbortController()
		const query = requested.query ? `?${new URLSearchParams({ q: requested.query })}` : ''
		requestLibraryMedia<{ candidates: MediaCandidate[] }>(`${path}/matches${query}`, controller.signal)
			.then(({ candidates }) => {
				if (!controller.signal.aborted) {
					setCandidates(candidates)
				}
			})
			.catch((error: unknown) => {
				if (!controller.signal.aborted) {
					setSearchError(mediaErrorMessage(error, 'Could not load matches.'))
				}
			})
		return () => controller.abort()
	}, [path, requested])

	return (
		<Modal isOpen={true} onClose={onClose} scrollBehavior="inside" classNames={{ base: 'qwb-sheet' }}>
			<ModalContent>
				<ModalHeader className="qwb-sheet-header">Choose a {provider} match</ModalHeader>
				<ModalBody>
					<p className="break-all text-small text-default-600">
						{title.observedFolders && title.observedFolders.length > 1
							? `This match applies to ${title.observedFolders.length} observed folders.`
							: title.folder}
					</p>
					{reviewReason && <p className="text-small text-warning-700">{reviewReason}</p>}
					<Form
						className="flex-row items-end"
						onSubmit={(event) => {
							event.preventDefault()
							if (regex) {
								return
							}
							setSearchError(undefined)
							setCandidates(undefined)
							setRequested({ query: search.trim() })
						}}
					>
						<Input
							label={`Search ${provider}`}
							value={search}
							onValueChange={setSearch}
							isDisabled={saving}
							description={regex && 'Filtering loaded matches'}
							isInvalid={Boolean(regex?.error)}
							errorMessage={regex?.error}
						/>
						<Button type="submit" variant="flat" isDisabled={saving || Boolean(regex)} isLoading={searching}>
							Search
						</Button>
					</Form>
					<MediaError message={searchError} />
					{(saving || saveState?.title.key === title.key) && <MediaMatchSaveNotice saveState={saveState} />}
					{searching && <Spinner size="sm" aria-label="Looking up metadata matches" className="self-center py-2" />}
					{visible?.length === 0 && !regex?.error && (
						<p className="text-small text-default-600">
							{regex ? 'No loaded matches fit this pattern.' : 'No matches found. Try another title.'}
						</p>
					)}
					<ul className="divide-y divide-divider">
						{visible?.map((candidate) => {
							const label = candidate.year === null ? candidate.title : `${candidate.title} (${candidate.year})`
							return (
								<li key={candidate.id} className="flex items-center justify-between gap-2 py-2">
									<span className="min-w-0 break-words text-small font-medium">
										{title.kind === 'movie' ? (
											<Link
												aria-label={`View ${label} on TMDB`}
												className="flex min-w-0 items-center gap-3 text-primary underline"
												href={`https://www.themoviedb.org/movie/${candidate.id}`}
												isExternal={true}
											>
												<MediaPoster kind="movie" url={candidate.posterUrl} />
												<span className="min-w-0 break-words">{label}</span>
											</Link>
										) : (
											label
										)}
									</span>
									<Button
										aria-label={`Use ${label}`}
										size="sm"
										className="shrink-0"
										variant="flat"
										color="primary"
										isDisabled={saving}
										isLoading={saveState?.title.key === title.key && saveState.candidateId === candidate.id}
										onPress={() => {
											dismissButton.current?.focus({ preventScroll: true })
											onSave(candidate.id)
										}}
									>
										Use match
									</Button>
								</li>
							)
						})}
					</ul>
				</ModalBody>
				<ModalFooter>
					<Button ref={dismissButton} variant="flat" onPress={onClose}>
						{saving ? 'Continue in background' : 'Cancel'}
					</Button>
				</ModalFooter>
			</ModalContent>
		</Modal>
	)
}
