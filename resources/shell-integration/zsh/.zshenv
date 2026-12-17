# Bootstrap the original startup files with the user's own ZDOTDIR. Only
# the first local shell gets the FILES socket, never its children.
typeset -g _eb_files_socket=$EB_FILES_SOCKET
if (( ${+EB_FILES_ZDOTDIR} )); then
  export ZDOTDIR=$EB_FILES_ZDOTDIR
else
  unset ZDOTDIR
fi
unset EB_FILES_SOCKET EB_FILES_ZDOTDIR

_eb_files_read() {
  emulate -L zsh
  local REPLY client directory
  zsocket -a -t "$1" || return
  client=$REPLY
  {
    if IFS= read -r -t 0.5 -d '' -u "$client" directory && [[ $directory == /* ]]; then
      if builtin cd -- "$directory"; then
        print -nu "$client" -- 1
        zle reset-prompt
      fi
    fi
  } always {
    exec {client}>&-
  }
}
_eb_files_listen() {
  emulate -L zsh
  [[ $CONTEXT == start ]] || return 0
  local REPLY
  zsocket -l "$_eb_files_socket" 2>/dev/null || return 0
  typeset -g _eb_files_fd=$REPLY
  zle -F "$_eb_files_fd" _eb_files_read
}
_eb_files_close() {
  emulate -L zsh
  [[ -n ${_eb_files_fd:-} ]] || return 0
  zle -F "$_eb_files_fd"
  exec {_eb_files_fd}>&-
  unset _eb_files_fd
  zf_rm -f -- "$_eb_files_socket"
}
_eb_files_init() {
  emulate -L zsh
  add-zsh-hook -d precmd _eb_files_init
  zmodload zsh/net/socket && zmodload -F zsh/files b:zf_rm || return 0
  autoload -Uz add-zle-hook-widget
  add-zle-hook-widget line-init _eb_files_listen
  add-zle-hook-widget line-finish _eb_files_close
}
autoload -Uz add-zsh-hook
add-zsh-hook precmd _eb_files_init

if [[ -r ${ZDOTDIR-$HOME}/.zshenv ]]; then
  source "${ZDOTDIR-$HOME}/.zshenv"
fi

# Run after login and interactive startup files. Use this bootstrap's own
# Resources/bin even when the bundle path contains spaces.
if [[ $OSTYPE == darwin* && -o interactive && -n $_eb_files_socket && -n ${EDEX_BROWSER_SESSION:-} ]]; then
  typeset -g _eb_next_bin="${${(%):-%x}:a:h:h:h}/bin"
  typeset -g _eb_next_browser_was_set=${+BROWSER} _eb_next_browser_before=${BROWSER-}

  _eb_next_browser_init() {
    emulate -L zsh
    add-zsh-hook -d precmd _eb_next_browser_init
    local old_bin=/Applications/EBARTNET-UI.app/Contents/Resources/bin
    local -i old_index=${path[(ie)$old_bin]} next_index=${path[(ie)$_eb_next_bin]}

    if [[ -x $_eb_next_bin/open && -x $_eb_next_bin/eb-open ]]; then
      # The legacy zshrc block puts the old bundle first and exports eb-open.
      # Undo that pair together and preserve a preexisting browser preference.
      if (( old_index < next_index || (old_index == next_index && old_index <= $#path) )) && [[ ${BROWSER-} == eb-open ]]; then
        if (( _eb_next_browser_was_set )); then
          export BROWSER=$_eb_next_browser_before
        else
          unset BROWSER
        fi
      fi
      path=("$_eb_next_bin" "${(@)path:#"$_eb_next_bin"}")
    fi

    unset _eb_next_bin _eb_next_browser_was_set _eb_next_browser_before
  }
  add-zsh-hook precmd _eb_next_browser_init
fi

# Install after user startup files, so direct mode can call the user's original
# function. The private mode file changes immediately for existing terminals.
if [[ -o interactive && -n ${EB_AGENT_MODE_FILE:-} && -n ${EB_AGENT_LAUNCHER:-} ]]; then
  typeset -g _eb_agent_mode_file=$EB_AGENT_MODE_FILE _eb_agent_launcher=$EB_AGENT_LAUNCHER
  typeset -g _eb_agent_permissions_file=${EB_AGENT_PERMISSIONS_FILE:-}
  unset EB_AGENT_MODE_FILE EB_AGENT_LAUNCHER EB_AGENT_PERMISSIONS_FILE
  function eb-herdr() { "$_eb_agent_launcher" "$@"; }
  # Full-access flag per agent, injected only when the app setting says "yolo".
  _eb_agent_yolo_flag() {
    emulate -L zsh
    case $1 in
      (codex) print -r -- --dangerously-bypass-approvals-and-sandbox ;;
      (claude|agy) print -r -- --dangerously-skip-permissions ;;
      (opencode) print -r -- --auto ;;
      (gemini) print -r -- --yolo ;;
      (pi) print -r -- --approve ;;
      (*) return 1 ;;
    esac
  }
  # Options that consume the next argument. Anything not listed is treated as
  # a boolean, so an unknown option value looks like a positional token and
  # blocks injection — the safe direction.
  _eb_agent_yolo_value_option() {
    emulate -L zsh
    case $1:$2 in
      (codex:-c|codex:--config|codex:--remote|codex:--remote-auth-token-env|codex:--env|codex:-i|codex:--image|codex:-m|codex:--model|codex:--local-provider|codex:-p|codex:--profile|codex:-s|codex:--sandbox|codex:-C|codex:--cd|codex:--add-dir|codex:-a|codex:--ask-for-approval|codex:--enable|codex:--disable) return 0 ;;
      (claude:--model|claude:--permission-mode|claude:--resume|claude:--settings|claude:--append-system-prompt|claude:--system-prompt|claude:--add-dir|claude:--agent|claude:--agents|claude:--allowedTools|claude:--allowed-tools|claude:--mcp-config|claude:--session-id|claude:--output-format|claude:--input-format) return 0 ;;
      (agy:--model|agy:--effort|agy:--project|agy:--conversation|agy:-r|agy:--resume|agy:--mode|agy:--settings|agy:--agent|agy:--add-dir|agy:--prompt-interactive|agy:-i|agy:--output-format|agy:--input-format|agy:--json-schema|agy:--log-file|agy:--print-timeout|agy:--remote-agent) return 0 ;;
      (gemini:-m|gemini:--model|gemini:-p|gemini:--prompt|gemini:-i|gemini:--prompt-interactive|gemini:-r|gemini:--resume|gemini:-w|gemini:--worktree|gemini:-e|gemini:--extensions|gemini:--approval-mode|gemini:--policy|gemini:--admin-policy|gemini:--session-file|gemini:--session-id|gemini:--delete-session|gemini:--allowed-mcp-server-names) return 0 ;;
      (pi:--provider|pi:--model|pi:--api-key|pi:--system-prompt|pi:--append-system-prompt|pi:--mode|pi:--session|pi:--session-id|pi:--session-dir|pi:--agent-dir|pi:--fork|pi:-n|pi:--name|pi:--models|pi:--tools|pi:-t|pi:--exclude-tools|pi:--extension|pi:-e|pi:--skill|pi:--theme|pi:--use-theme|pi:--tui-mode|pi:--thinking) return 0 ;;
      (opencode:--session|opencode:-s|opencode:--prompt|opencode:-p|opencode:--server|opencode:--log-level|opencode:--model|opencode:-m|opencode:--agent|opencode:--file|opencode:-f|opencode:--format|opencode:--title) return 0 ;;
    esac
    return 1
  }
  # Returns 0 when the invocation is not an interactive start: a known
  # non-interactive option for that agent, or a non-interactive subcommand in
  # the first positional slot. Used for both Herdr routing and the YOLO decision.
  _eb_agent_noninteractive() {
    emulate -L zsh
    local agent=$1
    shift
    local arg name value
    local -a args=("$@")
    local -i index=1 count=$# seen_token=0
    while (( index <= count )); do
      arg=${args[index]}
      name=${arg%%=*}
      value=
      [[ $arg == *=* ]] && value=${arg#*=}
      if [[ $arg == -* ]]; then
        case $name in
          (--version|-V|--help|-h) return 0 ;;
        esac
        case $agent:$name in
          (codex:--help|codex:-h|codex:--version|codex:-V) return 0 ;;
          (claude:--print|claude:-p|claude:--output-format|claude:--input-format|claude:--json-schema|claude:--bg|claude:--background|claude:--help|claude:-h|claude:--version|claude:-V) return 0 ;;
          (pi:--print|pi:-p|pi:--export|pi:--list-models|pi:--help|pi:-h|pi:--version|pi:-V) return 0 ;;
          (agy:--print|agy:-p|agy:--prompt|agy:--output-format|agy:--input-format|agy:--json-schema|agy:--help|agy:-h) return 0 ;;
          (gemini:--prompt|gemini:-p|gemini:--list-models|gemini:--list-sessions|gemini:--delete-session|gemini:-l|gemini:--list-extensions|gemini:--acp|gemini:--experimental-acp|gemini:--help|gemini:-h) return 0 ;;
          (opencode:--help|opencode:-h) return 0 ;;
        esac
      elif (( ! seen_token )); then
        # Only the first positional token can be a subcommand; later ones are
        # session ids or prompts.
        seen_token=1
        case $arg in
          (exec|app-server|mcp|mcp-server|completion|login|logout|auth|models|run|serve|acp) return 0 ;;
        esac
      fi
      if (( index < count )) && [[ $arg == -* && $arg != *=* ]] && _eb_agent_yolo_value_option "$agent" "$name"; then
        (( index++ ))
        value=${args[index]}
      fi
      if [[ $agent == pi && $name == --mode && $value != text ]]; then return 0; fi
      (( index++ ))
    done
    return 1
  }
  # Returns 0 when the user passed their own permission flag.
  _eb_agent_own_permissions() {
    emulate -L zsh
    local agent=$1
    shift
    local arg name
    for arg in "$@"; do
      name=${arg%%=*}
      case $agent:$name in
        (codex:-a|codex:-s|codex:--ask-for-approval|codex:--sandbox|codex:--dangerously-bypass-approvals-and-sandbox) return 0 ;;
        (claude:--dangerously-skip-permissions|claude:--permission-mode) return 0 ;;
        (agy:--dangerously-skip-permissions|agy:--mode|agy:--sandbox) return 0 ;;
        (opencode:--auto) return 0 ;;
        (gemini:-y|gemini:--yolo|gemini:--approval-mode) return 0 ;;
        (pi:-a|pi:--approve|pi:--no-approve|pi:-na) return 0 ;;
      esac
      # Short options with an attached value (-sread-only, -s=read-only).
      if [[ $agent == codex && $arg == -[as]* && $arg != --* ]]; then return 0; fi
    done
    return 1
  }
  # Returns 0 when the first positional token is a subcommand or a prompt we
  # cannot tell apart from one. Only `codex resume` is a known continuation.
  _eb_agent_positional_blocked() {
    emulate -L zsh
    local agent=$1
    shift
    local arg name token=''
    local -a args=("$@")
    local -i index=1 count=$# found=0
    while (( index <= count )); do
      arg=${args[index]}
      if [[ $arg != -* ]]; then
        token=$arg
        found=1
        break
      fi
      name=${arg%%=*}
      if [[ $arg != *=* ]] && _eb_agent_yolo_value_option "$agent" "$name"; then
        (( index++ ))
      fi
      (( index++ ))
    done
    (( found )) || return 1
    [[ $agent == codex && $token == resume ]] && return 1
    return 0
  }
  _eb_agent_run() {
    emulate -L zsh
    local agent=$1 mode=direct original=_eb_direct_$1
    shift
    local -i interactive=0
    [[ -t 0 && -t 1 ]] && interactive=1
    local -a yolo=()
    if (( interactive )) && [[ -n $_eb_agent_permissions_file && -r $_eb_agent_permissions_file ]] \
        && [[ $(<"$_eb_agent_permissions_file") == yolo ]] \
        && ! _eb_agent_noninteractive "$agent" "$@" \
        && ! _eb_agent_own_permissions "$agent" "$@" \
        && ! _eb_agent_positional_blocked "$agent" "$@"; then
      yolo=("$(_eb_agent_yolo_flag "$agent")")
    fi
    if [[ -r $_eb_agent_mode_file ]]; then mode=$(<"$_eb_agent_mode_file"); fi
    # Shell scripts and non-interactive CLI operations keep their usual stdout.
    if [[ $mode == herdr ]] && (( interactive )) && (( ${+commands[$agent]} || ${+functions[$original]} )) \
        && ! _eb_agent_noninteractive "$agent" "$@"; then
      if (( ${+commands[herdr]} )) && [[ -x $_eb_agent_launcher ]]; then
        if [[ $agent == codex ]] && (( ! ${@[(Ie)--no-daemon]} )); then
          "$_eb_agent_launcher" "$agent" --no-daemon "${yolo[@]}" "$@"
        else
          "$_eb_agent_launcher" "$agent" "${yolo[@]}" "$@"
        fi
        return $?
      fi
      print -u2 'Herdr jest niedostępny. Uruchamiam agenta w terminalu bezpośrednim.'
    fi
    if (( ${+functions[$original]} )); then
      "$original" "${yolo[@]}" "$@"
    else
      command "$agent" "${yolo[@]}" "$@"
    fi
  }
  _eb_agent_init() {
    emulate -L zsh
    add-zsh-hook -d precmd _eb_agent_init
    local agent
    for agent in codex agy opencode pi claude gemini; do
      if (( ${+functions[$agent]} )); then functions[_eb_direct_$agent]=${functions[$agent]}; fi
      functions[$agent]="_eb_agent_run $agent \"\$@\""
    done
  }
  add-zsh-hook precmd _eb_agent_init
fi
