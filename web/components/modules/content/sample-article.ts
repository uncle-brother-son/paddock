import type { ArticleText } from '@/lib/modules/article'
import type { ModulePicture, Paragraph } from '@/lib/modules/content'
import type { RichText } from '@/lib/sanity/schemas'

import { samplePicture } from './sample-media'

// For the stories only (W95): the words of Figma's "Blog post mockup" (1340:37261), and pictures drawn on the spot.

/** A picture of a shape, with no video: what a module's media is on the page. */
export const sampleMedia = (width: number, height: number, alt = 'A sample picture'): ModulePicture => ({ picture: samplePicture(width, height, alt), video: null })

/** Paragraphs as the modules take them, one to a string. */
export const paragraphs = (...texts: string[]): Paragraph[] => texts.map((text, index) => ({ key: `p${index + 1}`, text }))

/** Sanity's rich text: each string a paragraph; one that starts "- " a bullet. */
export const richText = (...texts: string[]): RichText =>
  texts.map((text, index) => {
    const bullet = text.startsWith('- ')
    return {
      _type: 'block',
      _key: `b${index + 1}`,
      style: 'normal',
      listItem: bullet ? 'bullet' : null,
      level: bullet ? 1 : null,
      children: [{ _type: 'span', _key: `b${index + 1}-1`, text: bullet ? text.slice(2) : text, marks: [] }],
      markDefs: [],
    }
  })

export const POST_TITLE = 'More Than Hot & Cold: How a Traditional Whisking Ritual Changed My View of Sauna Culture'

export const POST_DATE = { day: '2026-10-25', line: '25 October 2026' }

export const POST_INTRO = paragraphs(
  'Hi everyone, I’m Jo! I’m a new sauna host at The Paddock Wellness Club, but I’ve been hosting saunas in the Valley for around two years now. Apparently, Hebden Bridge has more saunas per square mile than anywhere else in the UK! So, if you’re into sauna culture, you are truly in the right place—come visit us.',
  'Recently, Henry (The Paddock’s Founder) suggested that a colleague and I attend the Sauna Master 101 training at Wild Spa WoWo down in Sussex. Even though it’s a massive drive from Yorkshire, I jumped at the opportunity. Dedicated sauna host training is still incredibly rare in the UK. Best of all, this particular course was hosted by Katie Bracher, someone I am a massive fan of. Katie helped ignite the UK’s modern sauna culture by establishing the first-ever beach sauna in Brighton, alongside the British Sauna Society. Through her training community, Community Saunas, she passes down authentic, nature-connected traditions to hosts all over the country. Knowing WoWo was her current sanctuary space, I had a feeling it was going to be deeply special.',
)

const text = (key: string, heading: string | null, words: RichText, align: ArticleText['align'] = 'left'): ArticleText => ({ key, heading, text: words, align })

export const WOODS = text(
  't1',
  'Stepping into the Woods',
  richText(
    'After a long six-hour drive, we landed just in time for me to experience three whole, glorious hours of a women-only sauna session—with the incredible bonus of my first-ever one-to-one traditional birch whisking ritual.',
    'Before it was my turn, I was able to witness the ritual being performed on someone else. It was such a rich, special learning experience to watch Faye, the whisking master, at work. She integrated pure essential oils and used a beautiful combination of red oak and birch whisks, coupled with waves of loyly (steam).',
    'When my turn came, Faye invited me to select a scent. I chose Rose oil, which I am drawn to at the moment. I was instructed to lie face down, nestling my cheek directly into a luxurious whisk of red oak leaves. As I inhaled, the aroma of the leaves instantly transported me to the forest floor. I could almost hear the trees whispering to each other.',
  ),
)

export const SEASONS = text(
  't2',
  'Moving Through the Seasons',
  richText(
    'As Faye began the treatment, she explained that we would move through the four seasons:',
    '- Winter: We started in a space that felt slow and restful. Faye gently fanned the hot air, cradling my head with the whisks as gentle waves of loyly washed over me. I completely melted into the wooden bench.',
    '- Spring: The energy became vibrant. Faye began a full-body whisk massage with lots of steam. She dipped the leaves into water, flicking them above me to create a warm “birch rain.”',
    '- Summer: Extra ladles of water hit the stones to create a full, intense steam experience, paired with a more frenetic body tapping with the whisks.',
    '- Autumn: Always my favorite season, this was a soothing, magical finish.',
  ),
)

export const ANTIDOTE = text(
  't3',
  'The Antidote to a Disconnected World',
  richText(
    'All too soon—though the ritual lasted about 7 minutes or so—I was left on the bench alone to recover. As I lay there, listening to the birds singing outside as dusk fell, I reflected on how connected I felt to the woodlands around me.',
    'In a world that is often so disconnected, so resistant to slowing down, and so unaware of nature’s gifts, a traditional sauna ritual feels like the ultimate antidote. It plugs us back into what really matters and guides us home to ourselves.',
  ),
)

/** Figma's two messages over the pictures of an ArticleImageSplit. */
export const MUCK_IN = { heading: 'Muck In', text: 'Get the behind the scenes of a modern working farm', button: { text: 'Read more', href: '/blog/muck-in' } }
export const SEASONS_CHANGE = { heading: 'Seasons Change', text: 'The end of on cycle is the beginning of another.', button: { text: 'Read more', href: '/blog/seasons-change' } }
