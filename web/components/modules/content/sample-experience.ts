import type { AddOnFeatureItem, FacilityRow } from '@/lib/modules/content'

import { paragraphs, sampleMedia } from './sample-article'

// For the stories only (W98): the words of Figma's The Experience (1340:35856), and pictures drawn on the spot.

const row = (key: string, title: string, ...text: string[]): FacilityRow => ({ key, title, text: paragraphs(...text), media: sampleMedia(500, 400, title) })

export const FACILITY_ROWS: FacilityRow[] = [
  row(
    'ritual',
    'The Hot & Cold Ritual',
    'Rooted in centuries of tradition, contrast therapy combines the deep warmth of sauna bathing with the refreshing intensity of cold-water immersion.',
    'The shift between temperatures creates a unique experience that can leave you feeling relaxed, refreshed and revitalised.',
    "Whether you're unwinding after a busy week, recovering from time spent on the hills or simply looking for a moment of stillness, there's no right or wrong way to enjoy your time here.",
    "It's your ritual, at your pace.",
  ),
  row(
    'sauna',
    'Our Finnish Sauna',
    'Step inside our traditional Finnish sauna and leave the outside world behind.',
    'Heated by a stone-filled Harvia heater, our sauna offers an authentic experience of deep, enveloping warmth.',
    'Take a seat, settle into the heat and enjoy the gentle steam of löyly as ice meets the hot stones.',
    "Whether you're here for a quiet moment of reflection or good conversation with others, it's a space to unwind and enjoy being present.",
  ),
  row(
    'plunges',
    'The Cold Plunges',
    "There's nothing quite like that first refreshing dip.",
    'Our three cold plunge pools offer an invigorating contrast to the sauna, bringing your attention firmly into the present.',
    'Take your time, find your breath and experience the clarity that comes from stepping into the cold.',
    "Whether you're taking your first plunge or it's already part of your weekly ritual, the experience is yours to enjoy.",
  ),
  row(
    'space',
    'Space to Slow Down',
    "The experience doesn't end when you step out of the sauna.",
    'Take a moment between rounds, enjoy the fresh Yorkshire air and settle into our indoor and outdoor relaxation spaces.',
    "Whether it's catching up with friends, enjoying a refreshing smoothie or simply sitting quietly and taking in the surroundings, there's no need to rush.",
    'Sometimes, doing very little is exactly what you need.',
  ),
]

const smoothie = (key: string, name: string): AddOnFeatureItem => ({ key, name, picture: sampleMedia(400, 500, `A ${name}`).picture })

export const SMOOTHIES: AddOnFeatureItem[] = [smoothie('knoll', 'High Brown Knoll Smoothie'), smoothie('tom', 'Tom Tittiman Smoothie'), smoothie('lumb', 'Lumb Falls Smoothie')]

export const COUNTRYSIDE = {
  line: 'Rooted in the Yorkshire Countryside',
  pictures: ['one', 'two', 'three', 'four'].map((key) => ({ key, ...sampleMedia(400, 500, `Picture ${key}`) })),
}

export const MORE_THAN_A_SAUNA = {
  text: paragraphs(
    "The Paddock is more than a sauna. It's a small part of our family farm, surrounded by open fields, rolling hills and the ever-changing Yorkshire seasons.",
    'From crisp winter mornings to long summer evenings, every visit feels a little different.',
  ),
  button: { text: 'Book Your Experience', href: '/book' },
  list: ['Changing facilities', 'Showers and toilets', 'Towel and robe hire', 'Freshly prepared smoothies and refreshments', 'On-site parking'],
}
