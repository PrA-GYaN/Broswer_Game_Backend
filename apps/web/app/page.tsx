export default function HomePage() {
  const gameServer = process.env.NEXT_PUBLIC_GAME_SERVER_URL ?? "not configured";
  return (
    <main>
      <h1>Hello from Project Arena</h1>
      <p>Sprint 0: the web app is live. The game arrives in later sprints.</p>
      <p>
        Game server: <code data-testid="game-server-url">{gameServer}</code>
      </p>
    </main>
  );
}
