-- Pictures are only shown, never read: text read from pictures earlier is removed.
DELETE FROM media_texts WHERE kind = 'image';
