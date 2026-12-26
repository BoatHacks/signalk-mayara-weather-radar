# Storm clips

`2025-07-02-east-frisia.storm.gz`: a thunderstorm crossing the East Frisian coast on 2 July 2025, 14:45 to 17:00 UTC, followed by a wide rain area. 28 pictures, 5 minutes apart, 113 x 113 km, centred on 53.509 N 7.789 E.

Source: Deutscher Wetterdienst (DWD), RADOLAN YW 5-minute radar composite, <https://opendata.dwd.de/climate_environment/CDC/grids_germany/5_minutes/radolan/>, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changed: cut out, resampled to an east/north grid and converted from rain amount to reflectivity (dBZ).

`2025-11-06-la-rapita.storm.gz`: a storm that grew over the Ebro delta in the night of 6 November 2025, 01:30 to 05:00 UTC. 43 pictures, 5 minutes apart, 113 x 113 km, centred on 40.61 N 0.62 E (off La Ràpita).

Source: EUMETNET OPERA, European radar composite of maximum reflectivity, <https://eumetnet.github.io/openradardata-documentation/>, licensed under CC BY 4.0. Changed: cut out, resampled to an east/north grid and rounded to whole dBZ. Made with `../opera.mjs`.

The clip data keeps that licence; it is not covered by this project's Apache License. How to make another clip: see `../clip.mjs`.
