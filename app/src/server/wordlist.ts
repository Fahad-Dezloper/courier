/**
 * The passphrase wordlist. Exactly 512 words, so each word is 9 bits and a
 * six-word passphrase is 54 bits of entropy.
 *
 * Why 512 and why six words: the passphrase is one half of the key that
 * derives the recipient's Stellar account (see derive.ts). Anyone who steals
 * the claim link alone can read the recipient public key off the ledger, so
 * they can test passphrase guesses offline, without touching this server. The
 * only defences against that are the size of this list and the cost of the
 * KDF. 512^6 = 1.8e16 candidates at ~0.4 s and 64 MiB of memory each is out of
 * reach of anything, let alone the few days a claim stays open. It was four
 * words while a claim was capped at five XLM; the cap is a hundred thousand
 * now, and the passphrase moved with it (see MAX_SEND_XLM in config.ts).
 *
 * The words are deliberately ordinary, concrete and short: a stranger has to
 * read one of these off a WhatsApp message and type it on a phone.
 *
 * Changing this list changes nothing about already-created claims (derivation
 * never reads the list, only the characters of the passphrase), but it must
 * stay at a power of two or the uniform sampling in derive.ts breaks.
 */

const RAW = `
amber apple anchor arrow attic acorn album alley arbor army apron ants avenue axle aspen atlas
bacon badge baker balcony banjo barley basket beacon beetle bench berry bishop blanket bloom bottle bridge
ballet bamboo bandit barge barn basil bazaar beagle beaver bistro blossom bobbin bonsai boulder bramble breeze
cabin cactus camera candle canvas canyon carpet castle cedar cellar chalk cherry chimney cider cinder clover
cabbage cable cadence cafe calico camel cameo canary candy caper caramel cardinal carrot cashew catkin celery
daisy dancer dawn deputy desert diamond diary dimple dinner diver dollar donkey drawer dream drizzle dune
eagle easel echo elbow elder ember emerald engine envoy equal escape estate etching evening exit eyelid
fabric falcon fancy farmer feather fennel ferry fiddle figure filter finch flannel flint floral forest fossil
fable facade fairway fallow fanfare fawn feline ferret festival fiber fig filbert finale firefly fixture flamingo
gable galaxy gallery garden garlic gazette ginger glacier glider globe gnome golden gossip granite gravel grove
gadget gaiter galley gambit garnet gateway gecko gelato gentle geyser gherkin giraffe glade gleam glitter goblet
habit hamlet hammer harbor harvest hazel heather hedge helmet herbal hermit hickory hollow honey hornet hostel
iceberg icicle igloo indigo ingot inkwell insect iris iron island ivory ivy idea ink inlet inner
jacket jade jasmine jersey jetty jewel jigsaw jockey jolly journal jovial juice jumbo juniper jungle justice
kayak kennel kernel kettle keyhole kidney kiln kilt kimono kindle kingdom kiosk kitchen kite kitten knight
label lagoon lantern lapel larch lattice laurel lavender ledger lemon lentil lettuce lichen lilac linen lobster
machine magnet mallow mango manor maple marble marigold marina market marrow meadow medal melon mentor mitten
medley mellow melody merit mermaid mesa mica midday midnight mill mimosa mingle minnow mint mirror mist
napkin nectar needle nephew nestle nettle nickel nimble noble nomad noodle notch novel nozzle nugget nutmeg
oakwood oasis oatmeal ocean octave office olive omelet onion opal opera orange orbit orchard osprey otter
paddle pageant palace pamphlet pantry papaya parcel parlor pasture patio pebble pelican pencil pepper petal pewter
piano picnic pigeon pilgrim pillar pilot pinecone pioneer piston pixel plateau platter plaza plume pocket pollen
quail quarry quartz quay quest quiche quill quilt quince quiver quota quote quartet queen query quiet
rabbit radish rafter rainbow raisin rampart ranger rapid rattle raven recipe relish ribbon ridge ripple river
saddle saffron sailor salmon sandal sapling satchel saucer scarlet scooter seagull season sequin shadow shelter silver
shingle shrimp sienna silk sketch skiff slate sleigh slipper smoke socket sonnet sparrow spindle spruce squash
tablet tabby taffy tailor tandem tangle tapestry tavern teapot tempo tender tennis thicket thimble thistle thunder
tiger timber tinder tinsel toffee tomato topaz torch tortoise totem toucan towel tower trellis tricycle trout
ukulele umbrella umpire unicorn uniform upland upper upward urban urchin usher utensil utopia upbeat update uplift
vacant valley vanilla vapor varnish vault velvet vendor venture verbena vessel vicar village vinegar violet voyage
wagon walnut walrus wander wardrobe warren wasabi wafer wicker widget willow window winter wisdom wombat wonder
yacht yarrow yeast yellow yeoman yodel yogurt yonder yucca zebra zenith zephyr zigzag zinnia zipper zodiac
`;

export const WORDS: readonly string[] = RAW.trim().split(/\s+/);

/** 2^9. Asserted at module load: a short list would silently weaken every key. */
export const WORD_BITS = 9;

if (WORDS.length !== 1 << WORD_BITS) {
  throw new Error(
    `wordlist must hold exactly ${1 << WORD_BITS} words, found ${WORDS.length}`,
  );
}

if (new Set(WORDS).size !== WORDS.length) {
  throw new Error("wordlist contains duplicates");
}
