import sqlite3
c = sqlite3.connect(r'D:\VScodeWorkspace\loy_showdown\core\data\m2c\battle.db')
for t in ['match_records', 'players', 'user_teams', 'matchup_matrix', 'user_coins', 'coin_transactions', 'daily_coin_claims']:
    try:
        cols = [r[1] for r in c.execute(f'PRAGMA table_info({t})')]
        print(t, ':', cols)
    except Exception as e:
        print(t, 'ERR', e)
print('players rows:', c.execute('SELECT id, nickname, account_id, rating FROM players').fetchall())
print('users rows:', c.execute('SELECT id, username FROM users').fetchall())
