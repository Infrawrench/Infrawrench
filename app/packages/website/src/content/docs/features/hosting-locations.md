---
title: Hosting locations
description: Say once where an Infrawrench Hosting environment lives, as a city or an area, optionally within a jurisdiction, and every placement and database resolves its own nearest region from it.
sidebar_order: 15
---

A [Hosting](./hosting.md) environment's location is entered once. Every placement it uses then picks its own region nearest that place: Infrawrench's VMs their nearest site, a Lambda function its nearest AWS region, a Cloud Run service its nearest Google Cloud region, and a database created from the canvas its provider's nearest region. So the pieces of an app end up next to each other without anyone looking up a region id.

```
location: London (jurisdiction: UK)
  ├── Infrawrench VMs     → the nearest Infrawrench site
  ├── AWS Lambda          → eu-west-2
  ├── Google Cloud Run    → europe-west2
  ├── Fly Machines        → lhr
  └── A new database      → its provider's nearest region
```

## Set a location

Open the environment's drawer (click the **Internet** node on the canvas) and pick a **Location**. The picker lists **Areas** and **Cities**, and a **Jurisdiction** beside them. A preview environment starts at production's location; change it in its own drawer if it should differ. In [app.yml](./hosting-app-yml.md#top-level) it is `location:` and `jurisdiction:`.

<insert [The environment drawer's Location section: the picker set to the area "Western Europe" with Jurisdiction "UK", and under it the preview "Resolves from London (the area's default) · UK" listing Infrawrench at London 0 km, AWS Lambda at eu-west-2 with its distance, Google Cloud Run at europe-west2, and a Fly Machines placement with an Override chip] here>

Under the picker, the drawer shows what the location resolves to right now: the city everything resolves from (and, for an area, why that one), then each placement the environment uses with the region it lands in and how far that is from the city. A region chosen by hand carries an **Override** chip, and a placement that cannot be placed shows why in red. The same resolution is part of every [plan](./hosting-releases.md#the-plan), so a deploy says where each piece went.

## Cities

A city (a metro) is a point. Every placement resolves to its region nearest that point. There are 74, each a city where a major cloud, edge or hosting provider has a region:

- **North America**: Ashburn, New York, Columbus, Moncks Corner, Atlanta, Miami, Chicago, Council Bluffs, Dallas, San Antonio, Denver, Phoenix, Salt Lake City, Las Vegas, Los Angeles, San Jose, Portland (Oregon), Seattle, Toronto, Montreal, Calgary, Queretaro
- **South America**: Sao Paulo, Santiago, Bogota
- **Europe**: London, Dublin, Paris, Marseille, Amsterdam, Brussels, Frankfurt, Berlin, Zurich, Geneva, Milan, Turin, Madrid, Vienna, Warsaw, Copenhagen, Stockholm, Oslo, Helsinki
- **Middle East**: Tel Aviv, Dubai, Abu Dhabi, Bahrain, Doha, Riyadh, Dammam, Jeddah
- **Africa**: Johannesburg, Cape Town, Lagos
- **Asia**: Tokyo, Osaka, Seoul, Hong Kong, Taipei, Singapore, Jakarta, Kuala Lumpur, Bangkok, Mumbai, Pune, Delhi, Hyderabad, Chennai, Bangalore
- **Oceania**: Sydney, Melbourne, Perth, Auckland

In `app.yml`, a city is its name in lowercase with dashes (`new-york`, `sao-paulo`, `portland`) or its name as written here.

## Areas

An area is a set of cities, for when you care roughly where and not which city. Every placement must land inside the area, and they land **together**, around one city of it, called the anchor, rather than each at its own nearest edge:

1. If the environment has a database inside the area (and inside the jurisdiction, when there is one), its region is the anchor, because a database is the one thing that cannot move cheaply.
2. Otherwise the area's default anchor: the city in it where the most providers have a region.
3. Every placement then resolves as if the anchor had been entered, among regions inside the area.

| Area                | Id                | Cities                                                                                                 | Default anchor | Suggests |
| ------------------- | ----------------- | ------------------------------------------------------------------------------------------------------ | -------------- | -------- |
| **Western Europe**  | `western-europe`  | London, Dublin, Paris, Marseille, Amsterdam, Brussels, Frankfurt, Zurich, Geneva, Milan, Turin, Madrid | Frankfurt      |          |
| **Northern Europe** | `northern-europe` | Stockholm, Oslo, Copenhagen, Helsinki                                                                  | Stockholm      |          |
| **Central Europe**  | `central-europe`  | Frankfurt, Berlin, Zurich, Geneva, Milan, Vienna, Warsaw                                               | Frankfurt      |          |
| **US East**         | `us-east`         | Ashburn, New York, Columbus, Moncks Corner, Atlanta, Miami                                             | Ashburn        | US       |
| **US Central**      | `us-central`      | Chicago, Columbus, Council Bluffs, Dallas, San Antonio, Denver                                         | Chicago        | US       |
| **US West**         | `us-west`         | Seattle, Portland, San Jose, Los Angeles, Las Vegas, Salt Lake City, Phoenix                           | Portland       | US       |
| **North America**   | `north-america`   | Every North American city above                                                                        | Ashburn        |          |
| **South America**   | `south-america`   | Sao Paulo, Santiago, Bogota                                                                            | Sao Paulo      |          |
| **Asia Pacific**    | `asia-pacific`    | Every Asian and Oceanian city above                                                                    | Singapore      |          |
| **East Asia**       | `east-asia`       | Tokyo, Osaka, Seoul, Hong Kong, Taipei                                                                 | Tokyo          |          |
| **South Asia**      | `south-asia`      | Mumbai, Pune, Delhi, Hyderabad, Chennai, Bangalore                                                     | Mumbai         | IN       |
| **Oceania**         | `oceania`         | Sydney, Melbourne, Perth, Auckland                                                                     | Sydney         |          |
| **Middle East**     | `middle-east`     | Tel Aviv, Dubai, Abu Dhabi, Bahrain, Doha, Riyadh, Dammam, Jeddah                                      | Dubai          |          |
| **Africa**          | `africa`          | Johannesburg, Cape Town, Lagos                                                                         | Johannesburg   |          |

The drawer and the plan always show which city an area resolved to and why (**next to a database**, or **the area's default**), so "Western Europe" never hides where things actually run.

## Jurisdictions

A jurisdiction is a legal limit, not a preference: **EU**, **UK**, **CH** (Switzerland), **US**, **CA** (Canada), **AU** (Australia), **JP** (Japan), **SG** (Singapore), **IN** (India) or **BR** (Brazil). Resolution never crosses it. A placement with no region inside the jurisdiction is **refused** in the plan, with the reason, rather than put somewhere else, and nothing deploys until you change it. A region whose country isn't known counts as outside, since it can't be shown to be inside.

An area and a jurisdiction are separate on purpose. Picking an area suggests a jurisdiction only when every city in it is inside one (US East suggests US); Western Europe spans the EU, the UK and Switzerland, so it suggests none and you choose. When the jurisdiction puts an area's default anchor outside it, the anchor moves to the area's city inside the jurisdiction nearest the default: Western Europe with UK anchors on London.

## How a placement resolves

For each placement, in this order:

1. Only regions the placement offers and the account has enabled count. Infrawrench's VMs offer their sites; a deploy target offers the regions its plugin declares, narrowed to the ones the connected account can use.
2. A region chosen by hand (an override) wins, unless it is outside the jurisdiction or not enabled: then the placement is refused, never moved.
3. The jurisdiction removes every region outside it.
4. For an area, every region outside the area goes too.
5. The nearest remaining region wins, by distance from the city (for an area, the anchor).

A placement that offers no regions, such as a Kubernetes cluster, resolves to no region and runs where it is.

## Override a region or a location

A service can differ from its environment in two ways, both under **Where it runs** in its **Settings**:

- **Region**: pick a region of its placement by hand instead of **Nearest to the location**. The list shows each region's distance from the location. The canvas marks an override with a chip, so a stray region is easy to see.
- **Location**: a different city or area for this service alone, instead of **Same as the environment** (`location:` on the service in `app.yml`).

## Workers placement hints

A Worker runs on Cloudflare's network rather than in a region, but Cloudflare can run it next to what it talks to. Infrawrench sets that for you; you never type a hint:

- A Worker on Infrawrench that reads a database variable runs with Cloudflare's smart placement, which places it by measured latency to what it calls.
- A Worker that uses no database gets no hint and runs next to each visitor, which is what you want for one that talks to nothing.
- A Worker on a Cloudflare Workers placement in your own account resolves like any other placement: its regions are the cloud regions Cloudflare can place a Worker beside (`aws:eu-west-2` and so on), and the nearest one to the location is its hint.

## Changing a location

A location change takes effect on the next deploy, and the plan lists where each placement moves. Services move with the release. Databases stay where they were created: a location change never moves one, so check the distance it leaves between the database and the rest ([Variables and databases](./hosting-variables-and-databases.md)).
