# Vendored protobuf schema

`RadarMessage.proto` is copied unchanged from
[MarineYachtRadar/mayara-server](https://github.com/MarineYachtRadar/mayara-server)
(`src/lib/protos/RadarMessage.proto`, Apache-2.0). It describes the binary spoke stream.

The decoder embeds the same schema as a string in `src/mayara/schema.ts` so the compiled
plugin needs no file lookup. A unit test fails if the two differ.
