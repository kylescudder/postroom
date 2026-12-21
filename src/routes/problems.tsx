import { createFileRoute } from '@tanstack/react-router'
import { Postroom } from '../components/Postroom'
export const Route = createFileRoute('/problems')({
  component: () => <Postroom view='problems' />
})
