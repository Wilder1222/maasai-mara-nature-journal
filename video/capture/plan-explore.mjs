// First look: object names, positions and a few stills (time of day, weather) from the app's home view.
const HOME = { pos: [-15.5, 15.5, 22.5], target: [0.4, -0.6, 0.6] }
const still = (name, hour, weather, preroll = 75, cam = HOME) => ({ name, still: true, preroll, at: () => ({ cam, hour, weather }) })

export default {
  out: `${process.env.KIROCREW_SCRATCH}/promo/explore`,
  probe: '^(animal_|tent|rock_|water_|jeep_root|balloon|camp|fire|kilima|baobab|termite)',
  objects: ['animal_elephant', 'animal_giraffe', 'animal_lion', 'animal_zebra', 'animal_rhino', 'animal_hippo', 'animal_leopard', 'animal_cheetah', 'animal_buffalo', 'animal_wildebeest', 'jeep_root', 'water_hippo', 'rock_lion'],
  printObjects: true,
  shots: [
    still('home_morning', 6.5, 'clear'),
    still('home_noon', 12.5, 'clear'),
    still('home_dusk', 17.75, 'clear'),
    still('home_night', 22.5, 'fireflies'),
    still('home_rain', 12.5, 'rain', 300),
    still('home_dust', 14, 'dust', 150),
  ],
}
