import type { FriendRow } from '../game/friends'

function Count({ value, early }: { readonly value: number; readonly early: number }) {
  return <td>{value}{early > 0 && <small>incl. {early} cut short</small>}</td>
}

/** The record against each friend, by name (plan P7.6). Only shown once there is a match. */
export function FriendsRecord({ friends }: { readonly friends: readonly FriendRow[] }) {
  return (
    <section className="friends-record" aria-labelledby="friends-record-title">
      <h3 id="friends-record-title" className="record-label">Friends</h3>
      <table className="tier-table">
        <caption className="sr-only">Your record against each friend</caption>
        <thead>
          <tr>
            <th scope="col">Friend</th>
            <th scope="col">Played</th>
            <th scope="col">Won</th>
            <th scope="col">Lost</th>
            <th scope="col">Drawn</th>
            <th scope="col">Win rate</th>
          </tr>
        </thead>
        <tbody>
          {friends.map((row) => (
            <tr key={row.name.toLowerCase()}>
              <th scope="row"><span className="tier-name">{row.name || 'No name given'}</span></th>
              <td>{row.games}</td>
              <Count value={row.wins} early={row.earlyWins} />
              <Count value={row.losses} early={row.earlyLosses} />
              <td>{row.draws}</td>
              <td>{row.winRate === null ? '—' : `${Math.round(row.winRate * 100)}%`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="record-note">Your last 100 online matches of any length, by the name each friend gave. A match is cut short when someone resigns or is gone for two minutes. They don’t count toward the wins and losses above, your rating or your achievements.</p>
    </section>
  )
}
