import { TablePagination } from '@/components/layout/TablePagination'
import type { Selection } from '@heroui/react'
import { IconArrowNarrowDown, IconArrowNarrowUp } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { memo } from 'react'

function TransferSpeed({ speed, total, type }: { speed: number; total: number; type: 'download' | 'upload' }) {
	const Arrow = type === 'download' ? IconArrowNarrowDown : IconArrowNarrowUp
	return (
		<span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
			<Arrow size={18} aria-hidden={true} />
			<span className="sr-only">{type === 'download' ? 'Download speed and session total' : 'Upload speed and session total'} </span>
			{`${prettyBytes(speed)}/s (${prettyBytes(total)})`}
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
	}) => (
		<TablePagination
			page={page}
			pages={pages}
			allowAllRows={true}
			onPageChange={onPageChange}
			rowsPerPage={rowsPerPage}
			onRowsPerPageChange={onRowsPerPageChange}
			summary={
				<>
					<TransferSpeed speed={serverDownloadSpeed} total={serverDownloadSessionTotal} type="download" />
					<TransferSpeed speed={serverUploadSpeed} total={serverUploadSessionTotal} type="upload" />
				</>
			}
		/>
	)
)
