//! Discords Antworten sind nirgends festgeschrieben und ändern sich ohne
//! Ankündigung. Rostfrei darf daran nie abstürzen: Hier laufen verfälschte
//! Ereignisse und unsinnige Texte durch alles, was sie liest.

use fastrand::Rng;
use rostfrei_core::session::Session;
use rostfrei_core::{interactions, manage, snowflake, social, threads};
use serde_json::{json, Map, Value};

fn ready() -> Value {
    json!({
        "v": 9, "session_id": "abc", "auth_session_id_hash": "h",
        "user": {"id": "100", "username": "ich", "global_name": "Ich", "avatar": null, "email": "x@example.org", "premium_type": 0},
        "users": [{"id": "200", "username": "mara", "global_name": "Mara", "avatar": "a1"}, {"id": "300", "username": "jonas"}],
        "guilds": [{
            "id": "1", "joined_at": "2020-01-01T00:00:00+00:00", "premium_subscription_count": 3,
            "properties": {"id": "1", "name": "Rust-Treff", "icon": "ic", "owner_id": "999", "features": ["COMMUNITY"], "premium_tier": 1,
                           "afk_channel_id": "12", "rules_channel_id": "11", "default_message_notifications": 1},
            "roles": [
                {"id": "1", "name": "@everyone", "permissions": "8", "position": 0, "color": 0},
                {"id": "50", "name": "Mods", "permissions": "0", "position": 5, "color": 16711680, "hoist": true},
            ],
            "channels": [
                {"id": "10", "type": 4, "name": "Allgemein", "position": 0},
                {"id": "11", "type": 0, "name": "chat", "position": 0, "parent_id": "10", "last_message_id": "5000", "rate_limit_per_user": 5},
                {"id": "12", "type": 2, "name": "Sprache", "position": 1, "parent_id": "10", "bitrate": 64000, "user_limit": 5},
                {"id": "13", "type": 15, "name": "fragen", "available_tags": [{"id": "7", "name": "neu", "emoji_name": "🦀"}],
                 "permission_overwrites": [{"id": "1", "type": 0, "allow": "0", "deny": "1024"}, {"id": "100", "type": 1, "allow": "1024", "deny": "0"}]},
                {"id": "14", "type": 13, "name": "Bühne"},
            ],
            "threads": [{"id": "20", "type": 11, "name": "Faden", "parent_id": "11", "owner_id": "200", "message_count": 4, "member_count": 2,
                         "thread_metadata": {"archived": false, "auto_archive_duration": 1440, "locked": false}, "member": {"muted": false}}],
            "emojis": [{"id": "70", "name": "rost", "animated": false, "roles": [], "available": true}],
            "stickers": [{"id": "71", "name": "s", "format_type": 1, "tags": "x"}],
            "voice_states": [{"user_id": "200", "channel_id": "12", "session_id": "v", "self_mute": true, "self_stream": true}],
            "stage_instances": [{"id": "5", "channel_id": "14", "topic": "Thema"}],
            "guild_scheduled_events": [{"id": "6", "name": "Treffen", "scheduled_start_time": "2026-12-24T18:00:00+00:00", "status": 1, "entity_type": 2, "channel_id": "12"}],
        }],
        "merged_members": [[{"user_id": "100", "roles": ["50"], "nick": "Nicki", "communication_disabled_until": null}]],
        "private_channels": [
            {"id": "60", "type": 1, "recipient_ids": ["200"], "last_message_id": "7000", "is_message_request": false},
            {"id": "61", "type": 3, "recipient_ids": ["200", "300"], "name": "Runde", "owner_id": "100", "icon": "g"},
        ],
        "read_state": {"version": 1, "partial": false, "entries": [
            {"id": "11", "last_message_id": "4000", "mention_count": 2}, {"id": "60", "last_message_id": "7000", "mention_count": 0},
        ]},
        "user_guild_settings": {"version": 1, "partial": false, "entries": [
            {"guild_id": "1", "muted": true, "mute_config": {"end_time": "2030-01-01T00:00:00+00:00", "selected_time_window": 3600}, "message_notifications": 1,
             "channel_overrides": [{"channel_id": "11", "muted": false, "message_notifications": 0}]},
            {"guild_id": null, "channel_overrides": [{"channel_id": "60", "muted": true}]},
        ]},
        "relationships": [{"id": "200", "type": 1, "nickname": "M", "since": "2020-01-01T00:00:00+00:00"}, {"id": "300", "type": 3}],
        "merged_presences": {"friends": [{"user_id": "200", "status": "online", "activities": [{"type": 4, "name": "Custom", "state": "hallo", "emoji": {"name": "🦀"}}]}], "guilds": [[]]},
        "user_settings": {"status": "dnd", "custom_status": {"text": "x", "emoji_name": "🦀", "expires_at": "2030-01-01T00:00:00+00:00"},
                          "guild_folders": [{"id": 1, "guild_ids": ["1"], "name": "Ordner", "color": 255}], "guild_positions": ["1"]},
    })
}

fn message() -> Value {
    json!({
        "id": "9000", "channel_id": "11", "guild_id": "1", "type": 0, "content": "Hallo <@200> <@&50> <#11> <:rost:70> `x` ||y|| [a](https://example.org)",
        "author": {"id": "200", "username": "mara", "global_name": "Mara"}, "member": {"roles": ["50"], "nick": "M"}, "timestamp": "2026-12-22T10:00:00+00:00",
        "mentions": [{"id": "100", "username": "ich", "member": {"roles": []}}], "mention_roles": ["50"], "mention_everyone": false,
        "attachments": [{"id": "1", "filename": "a.png", "content_type": "image/png", "size": 5}], "embeds": [{"title": "t"}], "sticker_items": [{"name": "s"}],
        "poll": {"question": {"text": "?"}}, "call": {"participants": ["200"]}, "referenced_message": {"id": "8999", "author": {"id": "100", "username": "ich"}, "content": "x"},
    })
}

fn events() -> Vec<(&'static str, Value)> {
    let voice = json!({"guild_id": "1", "user_id": "200", "channel_id": "12", "session_id": "v", "self_video": true, "member": {"roles": [], "user": {"id": "200", "username": "mara"}}});
    let thread = json!({"id": "21", "guild_id": "1", "type": 11, "name": "neu", "parent_id": "11", "thread_metadata": {"archived": false}});
    let event = json!({"id": "6", "guild_id": "1", "name": "Treffen", "scheduled_start_time": "2026-12-24T18:00:00+00:00", "status": 2, "user_count": 3});
    let role = json!({"guild_id": "1", "role_id": "50", "role": {"id": "51", "name": "Neu", "permissions": "2147483648", "position": 2, "color": 5}});
    let channel = json!({"id": "15", "guild_id": "1", "type": 0, "name": "neu", "position": 9, "permission_overwrites": []});
    let member = json!({"guild_id": "1", "user": {"id": "300", "username": "jonas"}, "roles": ["50"], "nick": "J", "joined_at": "2020-01-01T00:00:00+00:00"});
    let call = json!({"channel_id": "60", "message_id": "9", "region": "x", "ringing": ["100"], "voice_states": [{"user_id": "200", "channel_id": "60", "session_id": "v"}]});
    let item = json!({"member": {"user": {"id": "300", "username": "jonas"}, "roles": ["50"], "presence": {"status": "idle", "activities": []}}});
    let mut list = vec![
        ("GUILD_CREATE", ready()["guilds"][0].clone()),
        ("GUILD_UPDATE", json!({"id": "1", "name": "Anders", "icon": null, "features": [], "roles": [{"id": "1", "name": "@everyone", "permissions": "0"}]})),
        ("CHANNEL_RECIPIENT_ADD", json!({"channel_id": "61", "user": {"id": "400", "username": "neu"}})),
        ("CHANNEL_RECIPIENT_REMOVE", json!({"channel_id": "61", "user": {"id": "300", "username": "jonas"}})),
        ("GUILD_STICKERS_UPDATE", json!({"guild_id": "1", "stickers": [{"id": "72", "name": "s"}]})),
        ("GUILD_EMOJIS_UPDATE", json!({"guild_id": "1", "emojis": [{"id": "73", "name": "e"}]})),
        ("GUILD_MEMBERS_CHUNK", json!({"guild_id": "1", "members": [member.clone()], "chunk_index": 0, "chunk_count": 1})),
        ("THREAD_LIST_SYNC", json!({"guild_id": "1", "channel_ids": ["11"], "threads": [thread.clone()], "members": [{"id": "21"}]})),
        ("THREAD_MEMBER_UPDATE", json!({"id": "20", "guild_id": "1", "muted": true})),
        ("THREAD_MEMBERS_UPDATE", json!({"id": "20", "guild_id": "1", "member_count": 9, "added_members": [{"user_id": "100"}], "removed_member_ids": ["200"]})),
        ("MESSAGE_ACK", json!({"channel_id": "11", "message_id": "5000", "mention_count": 1, "manual": true})),
        ("CHANNEL_UNREAD_UPDATE", json!({"guild_id": "1", "channel_unread_updates": [{"id": "11", "last_message_id": "9999"}]})),
        ("PASSIVE_UPDATE_V1", json!({"guild_id": "1", "channels": [{"id": "11", "last_message_id": "9999"}]})),
        ("USER_GUILD_SETTINGS_UPDATE", ready()["user_guild_settings"]["entries"][0].clone()),
        ("USER_UPDATE", json!({"id": "100", "username": "ich2", "avatar": "b", "premium_type": 2})),
        ("RELATIONSHIP_ADD", json!({"id": "300", "type": 1, "user": {"id": "300", "username": "jonas"}, "since": "2020-01-01T00:00:00+00:00"})),
        ("RELATIONSHIP_UPDATE", json!({"id": "200", "type": 1, "nickname": "MM", "user_ignored": true})),
        ("RELATIONSHIP_REMOVE", json!({"id": "300"})),
        ("AUTH_SESSION_CHANGE", json!({"auth_session_id_hash": "neu"})),
        ("PRESENCE_UPDATE", json!({"user": {"id": "200"}, "guild_id": "1", "status": "idle", "activities": [{"type": 0, "name": "Spiel", "details": "d", "state": "s"}]})),
        ("GUILD_MEMBER_LIST_UPDATE", json!({
            "guild_id": "1", "id": "everyone", "member_count": 3, "online_count": 2, "groups": [{"id": "online", "count": 2}, {"id": "50", "count": 1}],
            "ops": [
                {"op": "SYNC", "range": [0, 99], "items": [{"group": {"id": "50", "count": 1}}, item.clone()]},
                {"op": "INSERT", "index": 1, "item": item.clone()}, {"op": "UPDATE", "index": 1, "item": item}, {"op": "DELETE", "index": 0},
                {"op": "INVALIDATE", "range": [0, 99]},
            ],
        })),
        ("USER_SETTINGS_UPDATE", ready()["user_settings"].clone()),
        ("READY_SUPPLEMENTAL", json!({"guilds": [{"id": "1"}], "merged_members": [[{"user_id": "200", "roles": ["50"]}]], "merged_presences": {"friends": [{"user_id": "200", "status": "dnd"}], "guilds": [[]]}})),
        ("STAGE_INSTANCE_CREATE", json!({"id": "5", "guild_id": "1", "channel_id": "14", "topic": "t"})),
        ("STAGE_INSTANCE_DELETE", json!({"id": "5", "guild_id": "1", "channel_id": "14"})),
        ("VOICE_CHANNEL_STATUS_UPDATE", json!({"id": "12", "guild_id": "1", "status": "Lötabend"})),
        ("VOICE_CHANNEL_START_TIME_UPDATE", json!({"id": "12", "guild_id": "1", "voice_start_time": 1700000000})),
        ("CHANNEL_INFO", json!({"guild_id": "1", "channels": [{"id": "12", "status": "x", "voice_start_time": 1700000000}]})),
        ("CALL_DELETE", json!({"channel_id": "60"})),
        ("THREAD_DELETE", json!({"id": "20", "guild_id": "1"})),
        ("CHANNEL_DELETE", json!({"id": "15", "guild_id": "1"})),
        ("GUILD_DELETE", json!({"id": "2", "unavailable": true})),
    ];
    for (names, d) in [
        (["GUILD_SCHEDULED_EVENT_CREATE", "GUILD_SCHEDULED_EVENT_UPDATE", "GUILD_SCHEDULED_EVENT_DELETE"].as_slice(), event),
        (["GUILD_ROLE_CREATE", "GUILD_ROLE_UPDATE", "GUILD_ROLE_DELETE"].as_slice(), role),
        (["CHANNEL_CREATE", "CHANNEL_UPDATE"].as_slice(), channel),
        (["GUILD_MEMBER_ADD", "GUILD_MEMBER_UPDATE"].as_slice(), member),
        (["THREAD_CREATE", "THREAD_UPDATE"].as_slice(), thread),
        (["VOICE_STATE_UPDATE"].as_slice(), voice),
        (["CALL_CREATE", "CALL_UPDATE"].as_slice(), call),
    ] {
        list.extend(names.iter().map(|n| (*n, d.clone())));
    }
    list
}

const WORDS: [&str; 44] = [
    "", " ", "\n", "\0", "a", "ä", "🦀", "👨‍👩‍👧", "\u{202e}", "\\", "`", "``", "```", "|", "||", "*", "**", "_", "~~", "# ", "> ", ">>> ", "-# ", "<", ">", "<@", "<@!", "<@&", "<#",
    "<:", "<a:x:", "<t:", "</", "<id:", ":", "[", "](", ")", "https://", "discord.gg/", "://discord.com/invite/", "100", "18446744073709551616", "-1",
];

fn text(rng: &mut Rng, max: usize) -> String {
    (0..rng.usize(..=max)).map(|_| WORDS[rng.usize(..WORDS.len())]).collect()
}

fn odd(rng: &mut Rng) -> Value {
    match rng.u8(..16) {
        0 | 1 => Value::Null,
        2 => json!(true),
        3 => json!(-1),
        4 => json!(0),
        5 => json!(1.5e300),
        6 => json!(u64::MAX),
        7 => json!(i64::MIN),
        8 => json!([]),
        9 => json!({}),
        10 => json!([null, [], {}, "1", 1]),
        11 => json!({"id": null, "user": 5, "0": []}),
        12 => json!("1"),
        13 => json!(rng.u64(..)),
        _ => json!(text(rng, 5)),
    }
}

/// Ersetzt, entfernt oder verdoppelt einzelne Teile.
fn damage(rng: &mut Rng, v: &mut Value, chance: u32) {
    if rng.u32(..1000) < chance {
        *v = odd(rng);
        return;
    }
    match v {
        Value::Array(list) => {
            for x in list.iter_mut() {
                damage(rng, x, chance);
            }
            if !list.is_empty() && rng.u32(..1000) < chance {
                let copy = list[rng.usize(..list.len())].clone();
                list.push(copy);
            }
        }
        Value::Object(map) => {
            for (_, x) in map.iter_mut() {
                damage(rng, x, chance);
            }
            if rng.u32(..1000) < chance {
                let keep: Map<String, Value> = map.iter().filter(|_| rng.u8(..) > 60).map(|(k, v)| (k.clone(), v.clone())).collect();
                *map = keep;
            }
        }
        _ => {}
    }
}

/// Alles, was die Oberfläche nach einem Ereignis abfragt.
fn look(s: &mut Session) {
    let views = json!([
        s.snapshot(), s.switch_index(), s.friends(), s.emoji_sets(), s.calls(), s.member_list_view(), s.guild_channels("1"),
        s.guild_channel_view("11"), s.guild_roles("1"), s.role_views("1", &["50".into()]), s.admin_view("1"), s.can_in_guild("1"),
        s.moderation_view("1", "200"), s.notify_view("1"), s.notify_view("@me"), s.sticker_sets("11"), s.find_members("1", "m", 10),
        s.member_display("1", "200"), s.guild_refs(&["1".into()]),
    ]);
    assert!(views.is_array());
    s.attention();
    s.presence_activities(0);
    s.expire_custom_status(u64::MAX);
    s.next_mute_end();
    s.lift_mutes(snowflake::now_ms());
    s.ack_targets(None, None);
    s.ack_targets(Some("1"), None);
    s.invite_channel("1", Some("11"));
    s.own_voice();
    for c in ["11", "12", "13", "14", "20", "60", "61", "x"] {
        s.voice_users(c);
        s.voice_place(c);
        s.place_name(c);
        s.is_ringing(c);
        s.read_marker(c);
        s.command_place(c);
        s.channel_kind(c);
    }
}

#[test]
fn damaged_events() {
    let mut rng = Rng::with_seed(1);
    let (ready, events, message) = (ready(), events(), message());
    let mut started = 0;
    for round in 0..260 {
        let chance = [0, 4, 15, 60][round % 4];
        let mut r = ready.clone();
        damage(&mut rng, &mut r, chance);
        // Ohne eigenes Konto gibt es keine Sitzung; dann mit einem heilen Anfang weiter.
        let Some(mut s) = Session::from_ready(&r).or_else(|| Session::from_ready(&ready)) else { panic!("READY") };
        started += 1;
        s.open_member_list("1", "11");
        look(&mut s);
        for _ in 0..40 {
            let (name, d) = &events[rng.usize(..events.len())];
            let mut d = d.clone();
            damage(&mut rng, &mut d, chance);
            s.apply(name, &d);
            let mut m = message.clone();
            damage(&mut rng, &mut m, chance);
            s.on_message_create(&m);
            s.decorate_message(&mut m);
            s.hides("200");
        }
        look(&mut s);
    }
    assert_eq!(started, 260);
}

#[test]
fn damaged_answers() {
    let mut rng = Rng::with_seed(2);
    let index = json!({
        "applications": [{"id": "1", "name": "Bot", "bot": {"id": "2"}}],
        "application_commands": [{"id": "5", "application_id": "1", "version": "6", "type": 1, "name": "wetter", "description": "d", "options": [
            {"type": 1, "name": "heute", "options": [{"type": 3, "name": "ort", "required": true, "choices": [{"name": "a", "value": "b"}]}, {"type": 4, "name": "tage", "min_value": 1}]},
        ]}],
    });
    let form = json!({"version": "1", "form_fields": [{"field_type": "TERMS", "label": "Regeln", "values": ["a", "b"], "required": true}], "description": "d"});
    let bans = json!([{"reason": "x", "user": {"id": "200", "username": "mara"}}]);
    let invite = json!({"code": "abc", "guild": {"id": "1", "name": "T", "icon": null, "features": []}, "channel": {"id": "11", "name": "chat"}, "approximate_member_count": 5});
    let user = json!([{"id": "200", "username": "mara", "burst": false}]);
    for round in 0..4000 {
        let chance = [5, 30, 120][round % 3];
        let mut bad = |v: &Value| {
            let mut v = v.clone();
            damage(&mut rng, &mut v, chance);
            v
        };
        let place = interactions::Place::Guild;
        interactions::merge_indexes(&[bad(&index), bad(&index)], place, Some(8));
        let f = bad(&form);
        manage::verification_supported(&manage::verification_form(&f));
        let _ = manage::verification_body(&f, &[json!(true), json!("x"), json!(3)]);
        manage::ban_views(&bad(&bans));
        manage::InviteView::from_value(&bad(&invite));
        manage::reactors(&bad(&user), |_| None);
        threads::forum_tags(&bad(&ready()["guilds"][0]["channels"][3]["available_tags"]));
        threads::ThreadMeta::from_value(&bad(&ready()["guilds"][0]["threads"][0]));
        social::Presence::parse(&bad(&ready()["merged_presences"]["friends"][0]));
    }
}

#[test]
fn nonsense_text() {
    let mut rng = Rng::with_seed(3);
    let mut s = Session::from_ready(&ready()).expect("READY");
    let mut m = message();
    for _ in 0..30_000 {
        let t = text(&mut rng, 9);
        manage::parse_invite(&t);
        manage::find_invites(&t);
        let _ = manage::clean_emoji(&t);
        let _ = manage::clean_note(&t);
        let _ = manage::check_image_data_url(&t);
        let _ = manage::audit_reason(Some(&t));
        social::parse_friend_name(&t);
        threads::clean_name(&t);
        snowflake::parse(&t);
        snowflake::parse_iso8601_ms(&t);
        s.find_members("1", &t, 5);
        m["content"] = json!(t);
        m["channel_id"] = json!(if rng.bool() { "11" } else { "60" });
        s.on_message_create(&m);
        s.decorate_message(&mut m);
    }
    for _ in 0..30_000 {
        let mut date = b"2026-12-24T18:00:00.123456+00:00".to_vec();
        for _ in 0..rng.usize(1..4) {
            let at = rng.usize(..date.len());
            date[at] = rng.choice(*b"0159-+:TZ. ").unwrap_or(b'9');
        }
        date.truncate(rng.usize(..=date.len()));
        snowflake::parse_iso8601_ms(&String::from_utf8_lossy(&date));
        snowflake::format_iso8601_ms(rng.u64(..));
    }
}
