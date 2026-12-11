import { frameViewLoader } from "../src/application/frameView";
import { frameComposer } from "../src/frame";

export const composerForSources = ({
  rasteriser,
  ...sources
}: Parameters<typeof frameViewLoader>[0] &
  Pick<Parameters<typeof frameComposer>[0], "rasteriser">) =>
  frameComposer({ loadView: frameViewLoader(sources), rasteriser });
