const frame = document.querySelector('iframe');
    const phone = document.querySelector('#phone');
    const tablet = document.querySelector('#tablet');
    const network = document.querySelector('#network');
    function resize(wide) {
      frame.classList.toggle('wide', wide);
      frame.contentWindow.scrollTo(0,0);
      phone.setAttribute('aria-pressed', String(!wide));
      tablet.setAttribute('aria-pressed', String(wide));
    }
    function connection(offline) {
      network.textContent = offline ? '恢复连接' : '模拟断网';
      network.setAttribute('aria-pressed', String(offline));
      frame.contentWindow.postMessage({offline}, location.origin);
    }
    phone.onclick = () => resize(false);
    tablet.onclick = () => resize(true);
    network.onclick = () => connection(network.getAttribute('aria-pressed') !== 'true');
    const query = new URLSearchParams(location.search);
    query.set('preview', '1');
    frame.onload = () => {
      network.disabled = false;
      network.setAttribute('aria-pressed', 'false');
      network.textContent = '模拟断网';
    };
    frame.src = 'field.html?' + query;
