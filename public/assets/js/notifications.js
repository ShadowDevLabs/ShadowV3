// `target`: the element (or, from older callers, its id) the notification goes in.
function ShowNotification(text, target) {
    const element = typeof target === "string" ? document.getElementById(target) : target;
    if (element) {
        const notification = document.createElement('div');
        notification.className = 'notification';
        notification.textContent = text;
        
        element.appendChild(notification);

        notification.classList.add('fade-in');

        setTimeout(() => {
            notification.classList.remove('fade-in');
            notification.classList.add('fade-out');
            setTimeout(() => {
                notification.remove();
            }, 1000); 
        }, 3000);
    }
}
