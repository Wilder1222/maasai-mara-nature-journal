import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { basisTranscoder } from './tools/vite-basis.mjs'

export default defineConfig({
  // Relative URLs everywhere: the delivery zip must run from any folder (no '/'-rooted paths).
  base: './',
  // basisTranscoder: <outDir>/basis/ when the build has KTX2 models (the HD build; src/scene/runtime.ts).
  plugins: [react(), tailwindcss(), basisTranscoder()],
  build: {
    chunkSizeWarningLimit: 1400,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three', 'three/webgpu', 'three/tsl'],
          r3f: ['@react-three/fiber', '@react-three/drei', 'camera-controls'],
        },
      },
    },
  },
})
