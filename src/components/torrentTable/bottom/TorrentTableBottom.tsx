import { TablePagination } from '@/components/layout/TablePagination'
import type { Selection } from '@heroui/react'
import { IconArrowNarrowDown, IconArrowNarrowUp } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { memo } from 'react'

function TransferSpeed({ speed, total, type }: { speed: number; total: number; type: 'download' | 'upload' }) {
	const Arrow = type === 'download' ? IconArrowNarrowDown : IconArrowNarrowUp
	const sessionTotal = prettyBytes(total)
	return (
		<span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums" title={`Session total ${sessionTotal}`}>
			<Arrow size={19} aria-hidden={true} className={type === 'download' ? 'text-primary' : 'text-success'} />
			<span className="sr-only">{type === 'download' ? 'Download speed ' : 'Upload speed '} </span>
			<span>{prettyBytes(speed)}/s</span>
			<span className="sr-only">, session total {sessionTotal}</span>
		</span>
	)
}

export const TorrentTableBottom = memo(
	({
		page,
		pages,
		onPageChange,
		rowsPerPage,
		onRowsPerPageChange,
		serverDownloadSessionTotal,
		serverDownloadSpeed,
		serverUploadSessionTotal,
		serverUploadSpeed,
		torrentCount,
		selectedCount,
	}: {
		page: number
		pages: number
		onPageChange: (page: number) => void
		rowsPerPage: string
		onRowsPerPageChange: (rowsPerPage: Selection) => void
		serverDownloadSessionTotal: number
		serverDownloadSpeed: number
		serverUploadSessionTotal: number
		serverUploadSpeed: number
		torrentCount: number
		selectedCount: number
	}) => (
		<footer className="qwb-torrent-footer">
			<div className="qwb-torrent-transfer" aria-label="Transfer speeds">
				<TransferSpeed speed={serverDownloadSpeed} total={serverDownloadSessionTotal} type="download" />
				<TransferSpeed speed={serverUploadSpeed} total={serverUploadSessionTotal} type="upload" />
			</div>
			<TablePagination
				page={page}
				pages={pages}
				allowAllRows={true}
				compactNavigation={true}
				onPageChange={onPageChange}
				rowsPerPage={rowsPerPage}
				onRowsPerPageChange={onRowsPerPageChange}
				ariaLabel="Torrent pagination"
				summary={
					<span>
						{selectedCount > 0
							? `${selectedCount.toLocaleString()} selected`
							: `${torrentCount.toLocaleString()} ${torrentCount === 1 ? 'torrent' : 'torrents'}`}
					</span>
				}
			/>
		</footer>
	)
)
