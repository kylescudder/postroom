import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
export default defineConfig({
  server: { port: 3016 },
  resolve: { tsconfigPaths: true },
  plugins: [tailwind(), tanstackStart(), react()]
})
