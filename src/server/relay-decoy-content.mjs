// Article bank for relay-host decoy sites (src/server/relay-decoy.mjs). Original writing, so every
// decoy reads like a small real blog. Each relay host gets one theme, a seeded subset of its posts in
// a seeded order, its own name, author, dates and look. Keep words that point at Shadow out of here
// (test/relay-hosts.test.mjs checks).

export const THEMES = {
  kitchen: {
    names: [
      ["Weeknight", "Kitchen"], ["Small", "Batch"], ["Cast Iron", "Notes"], ["Pantry", "Shelf"],
      ["Second", "Helping"], ["Plain", "Table"], ["Slow", "Simmer"], ["Butter", "& Salt"],
    ],
    tagline: ["Home cooking without the fuss.", "Recipes and kitchen notes from a home cook.", "What I've learned cooking for four on weeknights.", "Everyday food, written down so I remember it."],
    about: [
      "I started writing these notes because I kept forgetting what worked. Most of it is weeknight cooking for a family that is hungry by six, with the occasional weekend project when there is time.",
      "Nothing here is fancy. I cook on a regular stove with a few good pans, and I care more about a dish being repeatable than impressive. If something here works for you, that's the whole point.",
    ],
    posts: [
      {
        slug: "stock-from-scraps",
        title: "Making stock from the scraps you already throw out",
        body: [
          "For years I bought cartons of stock and threw away onion ends, carrot peels and chicken bones every week. The fix was a gallon freezer bag that lives in the freezer door. Anything that would make decent stock goes in, and when the bag is full, I make stock.",
          "Good candidates are onion skins and ends, carrot peels, celery leaves, leek tops, parsley stems, mushroom stems and any bones from a roast chicken. Skip anything from the cabbage family, which turns the whole pot bitter, and go easy on potato peels, which make it cloudy.",
          "Tip the frozen bag into a big pot, cover with cold water by an inch or two and bring it up slowly. Once it barely simmers, turn it down and leave it for two or three hours for chicken, about an hour for vegetables only. A hard boil emulsifies the fat and gives you greasy, murky stock.",
          "Strain it, cool it quickly in a sink of cold water and refrigerate it overnight. The fat sets on top and lifts off in one piece. I freeze it in pint containers and in an ice cube tray for the times a pan sauce only needs a few tablespoons.",
        ],
      },
      {
        slug: "why-your-rice-is-gummy",
        title: "Why your rice comes out gummy, and the two things that fix it",
        body: [
          "Gummy rice almost always comes down to surface starch and too much water. The grains are coated in loose starch from milling, and when that starch hits hot water it turns into glue.",
          "The first fix is rinsing. Put the rice in a bowl, cover it with cold water, swirl it with your hand and pour the cloudy water off. Do it three or four times, until the water is only slightly hazy. It takes a minute and it makes the biggest difference.",
          "The second is measuring. The ratio on most bags is generous. For long grain white rice on the stove I use one and a quarter cups of water per cup of rinsed rice, bring it to a boil, cover, turn it to the lowest setting for fifteen minutes and then leave it off the heat, lid on, for ten more.",
          "Don't lift the lid while it cooks. The rice is steaming as much as it is boiling, and every peek lets the steam out. When it's done, fluff it with a fork rather than a spoon, which mashes the grains together.",
        ],
      },
      {
        slug: "sheet-pan-dinners",
        title: "Sheet pan dinners that actually brown",
        body: [
          "The usual complaint about sheet pan dinners is that everything steams and turns pale. That happens when the pan is crowded. Vegetables release water as they cook, and if they are packed together the water has nowhere to go.",
          "Use the biggest pan that fits your oven, or two pans. Leave space between pieces, roughly a finger's width. Cut things so they finish at the same time: potatoes small, peppers and onions in big wedges, broccoli in large florets so the tops don't burn.",
          "Heat matters too. I roast at 425°F and put the empty pan in the oven while it heats. Tossing oiled vegetables onto a hot pan starts the browning right away instead of ten minutes in.",
          "Chicken thighs go on top of the vegetables for the last twenty five minutes, skin side up, so their fat drips down and seasons everything underneath. Finish with something sharp, like a squeeze of lemon or a spoon of vinegar, because roasted food tastes flat without a little acid.",
        ],
      },
      {
        slug: "keeping-a-pan-seasoned",
        title: "Keeping a cast iron pan seasoned without thinking about it",
        body: [
          "Cast iron has a reputation for being fussy, but most of the rules are overcautious. Seasoning is just thin layers of oil baked into a hard coating. Cooking with fat builds it up, and very little takes it off.",
          "Soap is fine. Modern dish soap won't strip polymerized oil. What does hurt the pan is soaking it, leaving it wet or running it through the dishwasher, all of which lead to rust.",
          "My routine is short. Wash it while it's still warm, dry it with a towel, then put it back on the burner for a minute to drive off the last of the water. While it's hot, rub in a few drops of neutral oil with a paper towel and wipe off as much as you can. It should look dry, not shiny.",
          "If it ever does rust, scrub the rust off with steel wool, wash and dry it, oil it very thinly and bake it upside down at 450°F for an hour. Then just start cooking in it again. Fried eggs and cornbread will undo years of neglect faster than any special treatment.",
        ],
      },
      {
        slug: "freezer-meals",
        title: "What freezes well and what doesn't",
        body: [
          "Cooking a double batch and freezing half is the easiest way I know to make busy weeks easier, but some foods come out of the freezer far better than others.",
          "Soups, stews, chili, curries and braises freeze very well. So do meatballs, cooked beans, pie dough, cookie dough portioned into balls, and bread, sliced first so you can take out a few pieces at a time.",
          "Dishes heavy in cream or milk can separate when they thaw, and potatoes in a soup turn grainy. Cooked pasta goes soft. Lettuce, cucumbers and anything meant to be crisp are a lost cause. For a soup I plan to freeze, I leave out the potatoes and pasta and add them fresh when I reheat it.",
          "Cool food completely before freezing, freeze it flat in bags so it stacks and thaws quickly, and label everything with the name and date. You will not remember what the orange brick in the back is in three months. Most cooked dishes are at their best within two or three months.",
        ],
      },
      {
        slug: "knife-sharpening-basics",
        title: "Knife sharpening for people who don't want a hobby",
        body: [
          "A dull knife is more dangerous than a sharp one, because you push harder and it slips. You don't need to become a sharpening enthusiast to keep a knife working well, though.",
          "There are two different jobs. Honing, with the steel rod that comes in knife sets, straightens the edge that bends over with use. A few light strokes on each side before cooking keeps the edge feeling sharp for weeks.",
          "Sharpening actually removes metal to make a new edge, and you only need it a few times a year. A simple pull through sharpener with ceramic slots is fine for most kitchen knives. A whetstone does a better job but takes practice.",
          "The paper test tells you when it's time. Hold a sheet of printer paper by one corner and slice down through it. A sharp knife glides through cleanly, while a dull one snags and tears. Store knives on a magnetic strip or in a block rather than loose in a drawer, where they knock against each other and dull faster.",
        ],
      },
    ],
  },
  cycling: {
    names: [
      ["Spoke", "& Chain"], ["Low", "Gear"], ["Gravel", "Notes"], ["Back", "Roads"],
      ["Tailwind", "Journal"], ["Flat", "Fix"], ["Rolling", "Miles"], ["Saddle", "Time"],
    ],
    tagline: ["Notes on riding and keeping a bike running.", "Home bike maintenance, written down.", "Commuting, weekend rides and fixing things myself.", "A bike blog for people who ride more than they shop."],
    about: [
      "I ride most days, mostly commuting and long weekend loops on back roads. I do my own maintenance because I got tired of waiting a week for small jobs at the shop, and these posts are the notes I wish I'd had when I started.",
      "Everything here is done with basic tools in a small apartment. If a job really needs a shop, I'll say so.",
    ],
    posts: [
      {
        slug: "fixing-a-flat-on-the-road",
        title: "Fixing a flat on the side of the road",
        body: [
          "Every ride, carry a spare tube in your size, two tire levers, a small pump or CO2 inflator, and a patch kit for the second flat. That kit fits in a saddle bag smaller than a sandwich.",
          "Take the wheel off, let out any remaining air and push the tire bead toward the center of the rim all the way around. That gives you slack. Hook a lever under the bead opposite the valve, pull it over the rim, and run a second lever around until one side is off.",
          "Before the new tube goes in, find what caused the flat. Run your fingers carefully around the inside of the tire and look at the tread. A thorn or a sliver of glass left in the tire will puncture the new tube within a mile.",
          "Put a little air in the new tube so it holds its shape, tuck it in starting at the valve, then roll the bead back on with your thumbs, finishing opposite the valve. Avoid using levers to put it back on, which is how tubes get pinched. Check that the tube isn't caught under the bead anywhere, then pump it up.",
        ],
      },
      {
        slug: "cleaning-a-chain",
        title: "How often to clean and lube a chain, and how",
        body: [
          "A clean, lubed chain shifts better, runs quieter and makes the expensive parts it touches last much longer. A worn chain chews through cassettes and chainrings.",
          "For most riding, wipe the chain down every week or two and lube it when it starts to sound dry. After wet or muddy rides, clean it the same day. Rain washes the lube off and the grit that stays behind acts like sandpaper.",
          "The quick version takes five minutes. Hold a rag around the lower run of the chain and backpedal for a minute to wipe off the surface grime. Put one drop of lube on each roller while backpedaling slowly, wait a few minutes for it to soak in, then wipe off the excess. Lube belongs inside the rollers, not on the outside, where it collects dirt.",
          "A chain checker tool, a few dollars, tells you when the chain has stretched enough to replace. Replacing chains on time is far cheaper than replacing a whole drivetrain.",
        ],
      },
      {
        slug: "tire-pressure",
        title: "Picking a tire pressure",
        body: [
          "The number printed on the sidewall is a maximum, not a recommendation. Riding at the maximum makes the bike feel fast on smooth pavement, but it rattles you on rough roads and gives the tire less grip.",
          "The right pressure depends on tire width, your weight and the surface. Wider tires run lower pressure. As a starting point, a 28 mm road tire for an average rider is often comfortable somewhere in the 70s psi, while a 40 mm gravel tire may be in the 30s.",
          "Adjust from there. If the ride feels harsh and the bike skips over bumps, drop a few psi. If the tire feels squirmy in corners, or you get pinch flats with two small parallel cuts in the tube, add a few.",
          "Tubes lose air slowly even without a puncture, so check pressure before every ride with a floor pump that has a gauge. A tire that feels fine when you squeeze it can still be 20 psi low.",
        ],
      },
      {
        slug: "adjusting-rear-derailleur",
        title: "Adjusting a rear derailleur that skips",
        body: [
          "If the chain hesitates between gears or skips under load, the cable tension is usually slightly off. The fix takes a barrel adjuster and some patience, not a shop visit.",
          "Shift to the smallest rear cog. Then shift up one click while turning the pedals. If the chain is slow to climb to the next cog, the cable needs more tension. Turn the barrel adjuster on the derailleur or shifter counterclockwise a quarter turn at a time until it shifts cleanly.",
          "If instead the chain wants to jump up two cogs or sounds noisy in the middle of the cassette, there's too much tension, so turn the adjuster clockwise.",
          "Work through every gear after each adjustment. If nothing fixes it, check that the derailleur hanger, the small piece of metal that holds the derailleur to the frame, isn't bent. A bent hanger from a fall is the most common cause of shifting that won't adjust, and that one is worth taking to a shop with an alignment tool.",
        ],
      },
      {
        slug: "commuting-in-the-rain",
        title: "Commuting through a wet season",
        body: [
          "Riding in the rain is mostly a gear problem. Full fenders make the biggest difference, keeping the spray off your back and your drivetrain. Clip-on fenders are better than nothing, but full ones that wrap most of the wheel keep you much drier.",
          "Lights matter more on grey days than at night, because drivers aren't expecting to look for them. Run a rear light on flashing mode and a front light even at midday.",
          "Brake earlier. Rim brakes take a moment to wipe the water off before they bite, and painted road lines and metal covers get slick. Take corners more upright and slower than you would in the dry.",
          "Keep a change of socks at work, and dry your shoes with newspaper stuffed inside. Clean and lube the chain more often through a wet season, because water strips the lube faster than you'd expect.",
        ],
      },
      {
        slug: "basic-tool-kit",
        title: "The home tool kit that covers most jobs",
        body: [
          "You don't need a full workshop. A set of metric hex keys, 2 through 8 mm, covers most bolts on a modern bike. Add a T25 Torx key for disc brake rotors and some stems.",
          "A floor pump with a gauge, tire levers, a chain checker and a chain tool for splitting and joining chains are the next additions. A pair of quick link pliers makes removing a chain much easier.",
          "A small torque wrench is worth it if your bike has carbon parts. Carbon seat posts and handlebars crack when overtightened, and the correct torque is usually printed right next to the bolt.",
          "Finally, a work stand changes everything. Being able to spin the wheels and pedals at chest height makes adjustments easier and far more pleasant than working with the bike upside down on the floor.",
        ],
      },
    ],
  },
  plants: {
    names: [
      ["Window", "Sill"], ["Leaf", "& Root"], ["Green", "Corner"], ["Potting", "Bench"],
      ["Slow", "Growth"], ["Soil", "Notes"], ["Morning", "Light"], ["Small", "Jungle"],
    ],
    tagline: ["Notes on keeping houseplants alive.", "A small apartment, a lot of plants.", "Houseplant care, mostly learned the hard way.", "Growing things indoors, one window at a time."],
    about: [
      "These notes started as a way to track what I'd killed and why. A few dozen plants later, the apartment is greener and the mistakes are less frequent.",
      "I don't have a greenhouse or grow lights in every room, just ordinary windows and a watering can, so everything here should work in a regular home.",
    ],
    posts: [
      {
        slug: "overwatering",
        title: "Overwatering is the usual problem",
        body: [
          "Most houseplants that die indoors are drowned, not dried out. Roots need air as much as water, and soil that stays soaked suffocates them until they rot.",
          "The fix is to water by need instead of by schedule. Push a finger two knuckles into the soil. If it's still damp, wait. Most common houseplants want the top couple of inches to dry before watering again, and succulents want the pot almost completely dry.",
          "When you do water, water thoroughly, until it runs out of the drainage hole, then empty the saucer after fifteen minutes. A good soak followed by a dry spell is far better than a small splash every few days.",
          "Signs of too much water include yellow lower leaves, soft stems near the soil line and soil that smells sour. If you see those, let the pot dry out well and check that it actually has a drainage hole. Decorative pots without one are the most common cause of the problem.",
        ],
      },
      {
        slug: "reading-light",
        title: "How much light does a window actually give?",
        body: [
          "Plant tags say things like bright indirect light, which is hard to picture. A rough way to judge it is the hand test. Hold your hand a foot above the spot at midday and look at the outline it casts. A crisp, dark outline means bright direct light. A soft but clear one means bright indirect light. A faint blur means low light.",
          "Light falls off quickly with distance from a window. A spot six feet back from a bright window can get a small fraction of the light right next to the glass, even though our eyes adjust and it looks just as bright.",
          "In the northern hemisphere, south facing windows get the most light, west windows get strong afternoon sun, east windows get gentler morning sun, and north windows get steady, dim light all day.",
          "Plants tell you when they're unhappy. Long, stretched stems and small new leaves mean not enough light. Bleached or crispy patches on leaves facing the window mean too much direct sun.",
        ],
      },
      {
        slug: "when-to-repot",
        title: "When to repot, and how big a pot to use",
        body: [
          "Repot when roots are circling the bottom of the pot or coming out of the drainage hole, when water runs straight through without soaking in, or when the plant dries out within a day or two of watering.",
          "Go up only one pot size, about an inch or two wider. A huge pot holds a lot of soil that the roots can't reach, and that soil stays wet for a long time, which leads straight back to root rot.",
          "Spring and early summer are the best time, when plants are actively growing and recover quickly. Water the day before so the root ball slides out more easily.",
          "Loosen circling roots gently with your fingers, set the plant at the same depth it was before, and fill around it with fresh mix. Water it in well and keep it out of strong direct sun for a week while it settles.",
        ],
      },
      {
        slug: "pothos-cuttings",
        title: "Propagating pothos and other trailing plants",
        body: [
          "Pothos, philodendrons and tradescantia are some of the easiest plants to propagate, and trimming them keeps the parent plant full instead of long and bare.",
          "Look for the small brown bumps along the stem where leaves join it. Those are nodes, and new roots grow from them. Cut just below a node, so each cutting has at least one node and a leaf or two.",
          "Put the cuttings in a glass of water with the nodes submerged and the leaves above the water, somewhere bright but out of direct sun. Change the water every week. Roots usually appear within two to four weeks.",
          "Once the roots are a couple of inches long, pot the cuttings in a small pot of regular mix and keep the soil a little more moist than usual for the first few weeks while the roots adjust to soil. Several cuttings in one pot make a fuller plant.",
        ],
      },
      {
        slug: "fungus-gnats",
        title: "Getting rid of fungus gnats",
        body: [
          "Those small black flies drifting around your plants are fungus gnats. They're harmless to people, but their larvae live in the top layer of damp soil and can damage seedlings and tender roots.",
          "The most effective fix is drying the soil out. The larvae need moisture, so letting the top two inches of soil dry completely between waterings breaks their life cycle. Bottom watering, where the pot sits in a tray of water for twenty minutes, keeps the surface drier.",
          "Yellow sticky traps catch the adults and show you how bad the problem is. A layer of coarse sand or fine gravel on top of the soil also makes it harder for adults to lay eggs.",
          "For a stubborn infestation, products containing a bacterium called BTI, sold as mosquito bits, can be soaked in water and used for watering. It targets the larvae and is considered safe for people and pets.",
        ],
      },
      {
        slug: "winter-care",
        title: "Looking after houseplants through the winter",
        body: [
          "Most houseplants slow down in winter as the days get shorter, so they need less water and no fertilizer. Watering on a summer schedule is a common way to rot roots in January.",
          "Move plants a little closer to windows to make up for the weaker light, but keep leaves from touching cold glass. Watch out for cold drafts from doors and for hot, dry air from heaters and radiators.",
          "Indoor air gets very dry when the heating runs. Grouping plants together raises the humidity around them a little, and a humidifier helps tropical plants like calatheas and ferns, which get crispy brown edges in dry air.",
          "Hold off on repotting and heavy pruning until spring. Some yellowing of older leaves is normal in winter. Steady new growth will pick up again once the days get longer.",
        ],
      },
    ],
  },
};

export const FIRST_NAMES = "Alex Jamie Morgan Taylor Casey Riley Jordan Sam Robin Avery Quinn Drew Elliot Hayden Leslie Marion Noel Parker Reese Shawn".split(" ");
export const LAST_INITIALS = "A B C D E F G H J K L M N P R S T W".split(" ");
