import { useMemo } from 'react'
import { Atmosphere } from './Atmosphere'
import { CameraRig } from './CameraRig'
import { Effects } from './Effects'
import { Jeep, Trail } from './Jeep'
import { Animals } from './Animals'
import { Extras } from './Extras'
import { useWorld, World } from './World'
import { PostFX } from './PostFX'
import { useGame } from '../store/game'

export function Experience() {
  const data = useWorld()
  const period = useGame(s => s.period)
  const animals = useMemo(() => data?.manifest.animals ?? [], [data?.manifest])
  return <>
    <Atmosphere period={period} bounds={data?.diorama.bounds ?? null} campfire={data?.diorama.campfire ?? null} />
    <CameraRig data={data} />
    {data && <World data={data}>
      <Animals diorama={data.diorama} animals={animals} terrain={data.terrain} />
      <Extras diorama={data.diorama} route={data.route} terrain={data.terrain} urls={data.manifest.extras} />
      <Jeep route={data.route} model={data.diorama.jeep} />
    </World>}
    {data && <Trail route={data.route} />}
    <Effects />
    <PostFX />
  </>
}
