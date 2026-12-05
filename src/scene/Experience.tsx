import { useMemo } from 'react'
import { Atmosphere } from './Atmosphere'
import { CameraRig } from './CameraRig'
import { Effects } from './Effects'
import { Jeep, Trail } from './Jeep'
import { Animals } from './Animals'
import { Extras } from './Extras'
import { Herd } from './Herd'
import { Weather } from './Weather'
import { useWorld, World } from './World'
import { PostFX } from './PostFX'
import { PhotoRig } from './Photo'

export function Experience() {
  const data = useWorld()
  const animals = useMemo(() => data?.manifest.animals ?? [], [data?.manifest])
  return <>
    <Atmosphere campfire={data?.diorama.campfire ?? null} />
    <CameraRig data={data} />
    {data && <World data={data}>
      <Animals diorama={data.diorama} animals={animals} terrain={data.terrain} />
      <Extras diorama={data.diorama} route={data.route} terrain={data.terrain} urls={data.manifest.extras} />
      <Jeep route={data.route} model={data.diorama.jeep} />
      <Herd diorama={data.diorama} route={data.route} terrain={data.terrain} urls={data.manifest.extras} />
      <Weather diorama={data.diorama} terrain={data.terrain} grass={data.grass} />
    </World>}
    {data && <Trail route={data.route} />}
    <Effects />
    <PostFX />
    <PhotoRig />
  </>
}
