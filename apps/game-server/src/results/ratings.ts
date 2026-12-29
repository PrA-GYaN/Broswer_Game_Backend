/** Player ratings with openskill (RES-02, ADR-006): every human is a team of one, ranked by placement. */
import type { Rating, RatingSystem } from "@arena/db";
import { ordinal, rate, rating } from "openskill";

const withOrdinal = ({ mu, sigma }: { mu: number; sigma: number }): Rating => ({ mu, sigma, ordinal: ordinal({ mu, sigma }) });

export const ratingSystem: RatingSystem = {
  initial: withOrdinal(rating()),
  rate: (players) =>
    rate(
      players.map(({ skill }) => [{ mu: skill.mu, sigma: skill.sigma }]),
      { rank: players.map((p) => p.placement) },
    ).map(([player]) => withOrdinal(player!)),
};
