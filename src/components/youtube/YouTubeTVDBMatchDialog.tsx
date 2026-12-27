import { MediaPoster } from '@/components/library/MediaPoster'
import { MediaError } from '@/components/library/mediaStatus'
import { Button, Form, Input, Link, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Spinner } from '@heroui/react'
import { IconExternalLink } from '@tabler/icons-react'
import { useEffect, useState } from 'react'
import { type YouTubeSource, type YouTubeTVDBMatch, requestYouTube, useYouTubeAction, youTubeSourceName, youTubeTVDBUrl } from './api.ts'

const queryLimit = 200

function initialQuery(source: YouTubeSource) {
	const title = source.label.trim() || source.title?.trim() || source.tvdbMatch?.title
	if (title) {
		return title.slice(0, queryLimit)
	}
	if (source.kind !== 'channel') {
		return ''
	}
	try {
		const path = new URL(source.url).pathname.split('/').filter(Boolean)
		if (path[0] !== 'channel') {
			const label = decodeURIComponent(path.at(path.at(-1) === 'videos' ? -2 : -1) ?? '')
			return (label.startsWith('@') ? label.slice(1) : label).slice(0, queryLimit)
		}
	} catch {
		return ''
	}
	return ''
}

export function YouTubeTVDBMatchDialog({
	source,
	onClose,
	onMatched,
}: { source: YouTubeSource; onClose: () => void; onMatched: (source: YouTubeSource) => void }) {
	const [search, setSearch] = useState(() => initialQuery(source))
	const [requested, setRequested] = useState(() => (search ? { query: search } : undefined))
	const [candidates, setCandidates] = useState<YouTubeTVDBMatch[]>()
	const [searchError, setSearchError] = useState<string>()
	const [savingId, setSavingId] = useState<number>()
	const save = useYouTubeAction()
	const currentMatch = source.tvdbMatch
	const searching = Boolean(requested && candidates === undefined && searchError === undefined)
	const path = `sources/${source.id}`

	useEffect(() => {
		if (!requested) {
			return
		}
		const controller = new AbortController()
		const { signal } = controller
		const query = new URLSearchParams({ q: requested.query })
		requestYouTube<{ candidates: YouTubeTVDBMatch[] }>(`${path}/tvdb-matches?${query}`, 'GET', signal).then(
			({ candidates }) => {
				if (!signal.aborted) {
					setCandidates(candidates)
				}
			},
			(error: unknown) => {
				if (!signal.aborted) {
					setSearchError(error instanceof Error ? error.message : 'Could not load TVDB matches.')
				}
			}
		)
		return () => controller.abort()
	}, [path, requested])

	function searchTVDB() {
		const query = search.trim()
		if (query) {
			setSearchError(undefined)
			setCandidates(undefined)
			setRequested({ query })
		}
	}

	async function match(candidate: YouTubeTVDBMatch) {
		if (save.pending || candidate.id === currentMatch?.id) {
			return
		}
		setSavingId(candidate.id)
		const updated = await save.run((signal) => requestYouTube<YouTubeSource>(`${path}/tvdb-match`, 'PUT', signal, { id: candidate.id }))
		if (updated) {
			onMatched(updated)
		}
	}

	return (
		<Modal
			isOpen={true}
			onClose={onClose}
			size="lg"
			scrollBehavior="inside"
			isDismissable={!save.pending}
			isKeyboardDismissDisabled={save.pending}
			hideCloseButton={save.pending}
		>
			<ModalContent>
				<ModalHeader>Match TVDB series</ModalHeader>
				<ModalBody>
					<p className="text-small text-default-600 [overflow-wrap:anywhere]">{youTubeSourceName(source)}</p>
					{currentMatch && (
						<div className="flex flex-wrap items-baseline gap-x-1 text-small text-default-600">
							<span>Currently linked to</span>
							<Link href={youTubeTVDBUrl(currentMatch)} size="sm" isExternal={true}>
								{currentMatch.title}
							</Link>
						</div>
					)}
					<Form
						className="flex-row items-end"
						onSubmit={(event) => {
							event.preventDefault()
							searchTVDB()
						}}
					>
						<Input
							label="Search TVDB"
							value={search}
							onValueChange={setSearch}
							maxLength={queryLimit}
							isDisabled={save.pending}
						/>
						<Button type="submit" variant="flat" isDisabled={save.pending || !search.trim()}>
							Search
						</Button>
					</Form>
					<MediaError message={save.error ?? searchError} />
					{searching && <Spinner size="sm" aria-label="Looking up TVDB matches" className="self-center py-2" />}
					{candidates?.length === 0 && <p className="text-small text-default-600">No matches found. Try another title.</p>}
					{candidates && candidates.length > 0 && (
						<ul className="divide-y divide-divider">
							{candidates.map((candidate) => {
								const label = candidate.year ? `${candidate.title} (${candidate.year})` : candidate.title
								const selected = currentMatch?.id === candidate.id
								return (
									<li key={candidate.id} className="flex items-center justify-between gap-2 py-2">
										<Link
											aria-label={`View ${label} on TVDB`}
											className="flex min-w-0 items-center gap-3 text-small"
											href={youTubeTVDBUrl(candidate)}
											isExternal={true}
										>
											<MediaPoster kind="show" url={candidate.posterUrl} />
											<span className="[overflow-wrap:anywhere]">{label}</span>
											<IconExternalLink size={14} className="shrink-0" aria-hidden="true" />
										</Link>
										<Button
											aria-label={selected ? `Current match ${label}` : `Use ${label}`}
											size="sm"
											variant="flat"
											color="primary"
											className="shrink-0"
											isDisabled={selected || save.pending}
											isLoading={save.pending && savingId === candidate.id}
											onPress={() => match(candidate)}
										>
											{selected ? 'Current match' : 'Use match'}
										</Button>
									</li>
								)
							})}
						</ul>
					)}
				</ModalBody>
				<ModalFooter>
					<Button variant="flat" onPress={onClose} isDisabled={save.pending}>
						Cancel
					</Button>
				</ModalFooter>
			</ModalContent>
		</Modal>
	)
}
