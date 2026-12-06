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
