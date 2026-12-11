import { Composition } from 'remotion';
import { Loop } from './Loop';
export const Root = () => (
  <Composition id="GyroxLoop" component={Loop} durationInFrames={30 * 32} fps={30} width={1920} height={1080} />
);
