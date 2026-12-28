import { mediaErrorMessage, requestLibraryMedia } from '@/api/libraryMedia'
import type { MediaMatchSave } from '@/api/useMediaMatch'
import { compileSearchPattern } from '@/lib/search'
import type { MediaCandidate, MediaTitle } from '@/types/library-media'
import { Button, Form, Input, Link, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Spinner } from '@heroui/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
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

function automaticMatchAction(title: MediaTitle) {
	if (title.metadata || title.matchStatus === 'matched') {
		return
	}
	if (title.kind === 'movie') {
		return 'auto-match'
	}
	if (title.torrentStatus === 'complete') {
		return 'match-from-trackers'
	}
}

function useAutomaticMatch(title: MediaTitle, path: string, onResult: (title: MediaTitle) => void) {
	const [action] = useState(() => automaticMatchAction(title))
	const [result, setResult] = useState<MediaTitle | null>()
	const matchResult = useRef(onResult)
	useLayoutEffect(() => {
		matchResult.current = onResult
	}, [onResult])

	useEffect(() => {
		if (!action) {
			return
		}
		const controller = new AbortController()
		const { signal } = controller
		async function checkMatch() {
			const response = await requestLibraryMedia<{ title?: MediaTitle }>(`${path}/${action}`, signal, 'POST').catch(() => null)
			if (signal.aborted) {
				return
			}
			const updatedTitle = response?.title
			if (updatedTitle?.matchStatus !== 'matched') {
				setResult(updatedTitle ?? null)
			}
			if (updatedTitle && (updatedTitle.matchStatus === 'matched' || updatedTitle.matchStatus === 'needs-review')) {
				matchResult.current(updatedTitle)
			}
		}
		// Run the mutation only after the dialog's StrictMode mount check.
		const scheduled = setTimeout(checkMatch, 0)
		return () => {
			clearTimeout(scheduled)
			controller.abort()
		}
	}, [action, path])

	const checkingMatch = action !== undefined && result === undefined
	const checkingLabel = action === 'auto-match' ? 'Looking for an automatic TMDB match' : 'Checking linked torrents for a match'
	return {
		checkingMatch,
		review: result ?? title,
		loadingLabel: checkingMatch ? checkingLabel : 'Looking up metadata matches',
	}
}

function matchReviewReason(title: MediaTitle) {
	if (title.kind === 'show' && title.matchReview?.reason === 'tracker-id-conflict') {
		return 'Linked torrents point to different TVDB entries.'
	}
	return movieMatchReviewReason(title)
}

function useMatchCandidates(path: string, waitingForMatch: boolean) {
	const [requested, setRequested] = useState({ query: '' })
	const [candidates, setCandidates] = useState<MediaCandidate[]>()
	const [searchError, setSearchError] = useState<string>()

	useEffect(() => {
		if (waitingForMatch) {
			return
		}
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
	}, [path, requested, waitingForMatch])

	function requestMatches(query: string) {
		setSearchError(undefined)
		setCandidates(undefined)
		setRequested({ query: query.trim() })
	}

	return { candidates, searchError, requestMatches }
}

export function MediaMatchDialog({
	title,
	onClose,
	onSave,
	onAutomaticResult,
	saveState,
}: {
	title: MediaTitle
	onClose: () => void
	onSave: (id: number) => void
	onAutomaticResult: (title: MediaTitle) => void
	saveState?: MediaMatchSave
}) {
	const [search, setSearch] = useState(title.title)
	const dismissButton = useRef<HTMLButtonElement>(null)
	const path = `titles/${encodeURIComponent(title.key)}`
	const provider = title.kind === 'movie' ? 'TMDB' : 'TVDB'
	const { checkingMatch, review, loadingLabel } = useAutomaticMatch(title, path, onAutomaticResult)
	const { candidates, searchError, requestMatches } = useMatchCandidates(path, checkingMatch)
	const reviewReason = matchReviewReason(review)
	const searching = candidates === undefined && searchError === undefined
	const saving = saveState?.candidateId !== undefined
	const regex = compileSearchPattern(search)
	const inputDisabled = saving || checkingMatch
	const searchDisabled = inputDisabled || Boolean(regex)
	const visible = regex ? candidates?.filter((candidate) => [candidate.title, ...candidate.aliases].some(regex.matches)) : candidates

	return (
		<Modal isOpen={true} onClose={onClose} scrollBehavior="inside">
			<ModalContent>
				<ModalHeader>Choose a {provider} match</ModalHeader>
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
							if (searchDisabled) {
								return
							}
							requestMatches(search)
						}}
					>
						<Input
							label={`Search ${provider}`}
							value={search}
							onValueChange={setSearch}
							isDisabled={inputDisabled}
							description={regex && 'Filtering loaded matches'}
							isInvalid={Boolean(regex?.error)}
							errorMessage={regex?.error}
						/>
						<Button type="submit" variant="flat" isDisabled={searchDisabled} isLoading={searching}>
							Search
						</Button>
					</Form>
					<MediaError message={searchError} />
					{(saving || saveState?.title.key === title.key) && <MediaMatchSaveNotice saveState={saveState} />}
					{searching && (
						<Spinner
							size="sm"
							label={loadingLabel}
							classNames={{ base: 'flex-row self-center py-2', label: 'm-0 text-small' }}
						/>
					)}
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
