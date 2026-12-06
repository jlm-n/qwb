import { heroui } from '@heroui/theme'

const purple = {
	50: '#f6f0ff',
	100: '#eee3fd',
	200: '#dfd6fc',
	300: '#c4a5fa',
	400: '#b48bf3',
	500: '#a175e8',
	600: '#854bd6',
	700: '#6a2cb9',
	800: '#501b90',
	900: '#2d015d',
}

/** @type {import('tailwindcss').Config} */
module.exports = {
	content: [
		'./index.html',
		'./src/layouts/**/*.{js,ts,jsx,tsx,mdx}',
		'./src/pages/**/*.{js,ts,jsx,tsx,mdx}',
		'./src/components/**/*.{js,ts,jsx,tsx,mdx}',
		'./node_modules/@heroui/theme/dist/**/*.{js,ts,jsx,tsx}',
	],
	theme: {
		extend: {},
	},
	darkMode: 'class',
	plugins: [
		heroui({
			themes: {
				light: {
					colors: {
						primary: { ...purple, DEFAULT: purple[700], foreground: '#ffffff' },
						focus: purple[700],
					},
				},
				dark: {
					colors: {
						primary: {
							50: purple[900],
							100: purple[800],
							200: purple[700],
							300: purple[600],
							400: purple[500],
							500: purple[400],
							600: purple[300],
							700: purple[200],
							800: purple[100],
							900: purple[50],
							DEFAULT: purple[300],
							foreground: purple[900],
						},
						focus: purple[300],
					},
				},
			},
		}),
	],
}
