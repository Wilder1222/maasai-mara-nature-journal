import { useEffect, useState } from 'react'
import { Atmosphere } from './Atmosphere'
import { CameraRig } from './CameraRig'
import { Effects } from './Effects'
import { Jeep, Trail } from './Jeep'
import { Animals } from './Animals'
import { useWorld, World } from './World'
import { PostFX } from './PostFX'
import { useGame } from '../store/game'
import { asset } from '../asset'

export function Experience() {
  const data = useWorld()
  const period = useGame(s => s.period)
  const [animals, setAnimals] = useState<string[]>([])
  useEffect(() => {
    fetch(asset('models/manifest.json')).then(r => (r.ok ? r.json() : {})).then((m: { animals?: string[] }) => setAnimals(m.animals ?? [])).catch(() => {})
  }, [])
  return <>
    <Atmosphere period={period} bounds={data?.diorama.bounds ?? null} campfire={data?.diorama.campfire ?? null} />
    <CameraRig data={data} />
    {data && <World data={data}>
      <Animals diorama={data.diorama} animals={animals} />
      <Jeep route={data.route} model={data.diorama.jeep} />
    </World>}
    {data && <Trail route={data.route} />}
    <Effects />
    <PostFX />
  </>
}
