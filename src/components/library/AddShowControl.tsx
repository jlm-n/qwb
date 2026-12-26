import { useLibraryMediaAction } from '@/api/libraryMedia'
import { compileSearchPattern } from '@/lib/search'
import type { WatchlistShow } from '@/types/library-acquisition'
import type { MediaCandidate } from '@/types/library-media'
import { Button, Form, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@heroui/react'
import { IconPlus } from '@tabler/icons-react'
import { useState } from 'react'
import { MediaPoster } from './MediaPoster.tsx'
import { MediaError } from './mediaStatus.tsx'

function AddShowDialog({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
	const [query, setQuery] = useState('')
	const [selectedId, setSelectedId] = useState<number>()
	const lookup = useLibraryMediaAction<{ candidates: MediaCandidate[] }>()
	const add = useLibraryMediaAction<{ show: WatchlistShow }>()
	const pattern = compileSearchPattern(query)
	const candidates = lookup.data?.candidates
	const results = pattern ? candidates?.filter((candidate) => [candidate.title, ...candidate.aliases].some(pattern.matches)) : candidates
	const canSearch = Boolean(query.trim()) && !pattern && !lookup.pending && !add.pending

	async function addShow(id: number) {
		setSelectedId(id)
		if (await add.run(`watchlist/shows/${id}`, 'PUT')) {
			onAdded()
		}
	}

	return (
		<Modal
			isOpen={true}
			onClose={onClose}
			scrollBehavior="inside"
			size="xl"
			isDismissable={!add.pending}
			isKeyboardDismissDisabled={add.pending}
			hideCloseButton={add.pending}
		>
			<ModalContent>
				<ModalHeader>Add TV show to watchlist</ModalHeader>
				<ModalBody>
					<Form
						className="flex-row items-start"
						onSubmit={(event) => {
							event.preventDefault()
							if (canSearch) {
								add.reset()
								lookup.run(`shows/search?${new URLSearchParams({ q: query.trim() })}`)
							}
						}}
					>
						<Input
							aria-label="TV show title"
							placeholder="TV show title"
							value={query}
							onValueChange={setQuery}
							isClearable={true}
							isDisabled={add.pending}
							description={pattern && (candidates ? 'Filtering loaded shows' : 'Search by title first to load shows.')}
							isInvalid={Boolean(pattern?.error)}
							errorMessage={pattern?.error}
						/>
						<Button color="primary" type="submit" className="shrink-0" isDisabled={!canSearch} isLoading={lookup.pending}>
							Search TVDB
						</Button>
					</Form>
					<MediaError message={lookup.error ?? add.error} />
					{results?.length === 0 && !pattern?.error && (
						<p className="text-small text-default-600">
							{pattern ? 'No loaded shows fit this pattern.' : 'No matching TV shows.'}
						</p>
					)}
					{results && results.length > 0 && (
						<ul className="divide-y divide-divider" aria-label="TVDB results">
							{results.map((candidate) => {
								const label = candidate.year === null ? candidate.title : `${candidate.title} (${candidate.year})`
								return (
									<li key={candidate.id} className="flex items-center justify-between gap-3 py-2">
										<div className="flex min-w-0 items-center gap-3">
											<MediaPoster kind="show" url={candidate.posterUrl} />
											<span className="min-w-0 break-words text-small font-medium">{label}</span>
										</div>
										<Button
											size="sm"
											variant="flat"
											color="primary"
											aria-label={`Add ${label}`}
											isLoading={add.pending && selectedId === candidate.id}
											isDisabled={add.pending}
											onPress={() => addShow(candidate.id)}
										>
											Add
										</Button>
									</li>
								)
							})}
						</ul>
					)}
				</ModalBody>
				<ModalFooter>
					<Button variant="flat" onPress={onClose} isDisabled={add.pending}>
						Close
					</Button>
				</ModalFooter>
			</ModalContent>
		</Modal>
	)
}

export function AddShowControl({ enabled, onAdded }: { enabled: boolean; onAdded: () => void }) {
	const [open, setOpen] = useState(false)

	return (
		<>
			<Button
				size="sm"
				color="primary"
				isDisabled={!enabled}
				startContent={<IconPlus aria-hidden={true} size={16} />}
				onPress={() => setOpen(true)}
			>
				Add TV show
			</Button>
			{open && (
				<AddShowDialog
					onClose={() => setOpen(false)}
					onAdded={() => {
						setOpen(false)
						onAdded()
					}}
				/>
			)}
		</>
	)
}
