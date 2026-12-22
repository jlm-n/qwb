import DefaultTheme from 'vitepress/theme'
import QwbLanding from './QwbLanding.vue'
import './style.css'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('QwbLanding', QwbLanding)
  },
}
