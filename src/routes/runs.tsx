import { createFileRoute } from '@tanstack/react-router'
import { Postroom } from '../components/Postroom'
export const Route = createFileRoute('/runs')({
  component: () => <Postroom view='runs' />
})
