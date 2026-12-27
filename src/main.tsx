import React from 'react'
import ReactDOM from 'react-dom/client'
import { HashRouter } from 'react-router-dom'

import App from './App.tsx'
import { Provider } from './provider.tsx'
import '@/styles/globals.css'
import '@/styles/glass.css'
import '@/styles/mobile-navigation.css'
import '@/styles/media-details.css'

const rootElement = document.getElementById('root')
if (!rootElement) {
	throw new Error('Missing root element')
}

ReactDOM.createRoot(rootElement).render(
	<React.StrictMode>
		<HashRouter>
			<Provider>
				<App />
			</Provider>
		</HashRouter>
	</React.StrictMode>
)
