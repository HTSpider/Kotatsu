// No ffmpeg on the phone. Android's own 'false' runs and fails, so anything that needs ffmpeg gives up quietly.
module.exports = '/system/bin/false'
